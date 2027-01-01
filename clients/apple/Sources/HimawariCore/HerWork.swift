import Foundation

private struct GatewayEnvelopeOf<Payload: Decodable>: Decodable {
    let payload: Payload
}

func gatewayPayload<Payload: Decodable>(_ type: Payload.Type, from data: Data) throws -> Payload {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
    return try decoder.decode(GatewayEnvelopeOf<Payload>.self, from: data).payload
}

public enum SpokenRating: String, Codable, Sendable, CaseIterable, Identifiable {
    case useful
    case unneeded

    public var id: String { rawValue }
}

public struct SpokenExplanation: Decodable, Sendable, Equatable {
    public struct Cause: Decodable, Sendable, Equatable {
        public enum Kind: Equatable, Sendable {
            case mail
            case reminder
            case memory
            case timer
            case perception
            case subthread
            case other

            init(_ raw: String) {
                switch raw {
                case "mail": self = .mail
                case "reminder": self = .reminder
                case "memory_saved": self = .memory
                case "timer": self = .timer
                case "perception_episode": self = .perception
                case "subthread", "result_board", "subthread_continue": self = .subthread
                default: self = .other
                }
            }
        }

        public let kind: Kind
        public let at: Date
        public let summary: String?
        public let memoryId: String?

        enum CodingKeys: String, CodingKey { case kind, at, summary, memoryId }

        public init(kind: Kind, at: Date, summary: String?, memoryId: String?) {
            self.kind = kind
            self.at = at
            self.summary = summary
            self.memoryId = memoryId
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            kind = Kind(try container.decode(String.self, forKey: .kind))
            at = try container.decode(Date.self, forKey: .at)
            summary = try container.decodeIfPresent(String.self, forKey: .summary)
            memoryId = try container.decodeIfPresent(String.self, forKey: .memoryId)
        }
    }

    public struct Decision: Decodable, Sendable, Equatable, Identifiable {
        public let decisionId: String
        public let decidedAt: Date
        public let pushed: Bool
        public let reason: String?
        public let cause: Cause
        public var id: String { decisionId }

        public init(decisionId: String, decidedAt: Date, pushed: Bool, reason: String?, cause: Cause) {
            self.decisionId = decisionId
            self.decidedAt = decidedAt
            self.pushed = pushed
            self.reason = reason
            self.cause = cause
        }
    }

    public let messageId: String
    public var rating: SpokenRating?
    public let decisions: [Decision]

    public init(messageId: String, rating: SpokenRating?, decisions: [Decision]) {
        self.messageId = messageId
        self.rating = rating
        self.decisions = decisions
    }

    public var reasons: [String] {
        var seen = Set<String>()
        return decisions.compactMap(\.reason).filter { seen.insert($0).inserted }
    }

    public static func decode(_ data: Data) throws -> SpokenExplanation {
        try gatewayPayload(SpokenExplanation.self, from: data)
    }
}

public enum StatsSpan: String, Codable, Sendable, CaseIterable, Identifiable {
    case week
    case fourWeeks = "four_weeks"

    public var id: String { rawValue }
}

public enum StatsTrend: Equatable, Sendable {
    case up
    case down
    case same
}

public enum StatsRate: Equatable, Sendable {
    case value(Double, rated: Int, of: Int)
    case tooFew(Int)
}

public struct DecisionStats: Decodable, Sendable, Equatable {
    public struct Period: Decodable, Sendable, Equatable {
        public let start: Date
        public let end: Date
        public let spoken: Int
        public let rated: Int
        public let useful: Int
        public let unneeded: Int

        public init(start: Date, end: Date, spoken: Int, rated: Int, useful: Int, unneeded: Int) {
            self.start = start
            self.end = end
            self.spoken = spoken
            self.rated = rated
            self.useful = useful
            self.unneeded = unneeded
        }
    }

    public struct Recall: Decodable, Sendable, Equatable {
        public let at: Date
        public let correct: Int
        public let asked: Int

        public init(at: Date, correct: Int, asked: Int) {
            self.at = at
            self.correct = correct
            self.asked = asked
        }

        public var share: Double { Double(correct) / Double(max(asked, 1)) }
    }

    public let span: StatsSpan
    public let minimumSamples: Int
    public let current: Period
    public let previous: Period
    public let recall: Recall?
    public let previousRecall: Recall?

    public init(span: StatsSpan, minimumSamples: Int, current: Period, previous: Period, recall: Recall?, previousRecall: Recall?) {
        self.span = span
        self.minimumSamples = minimumSamples
        self.current = current
        self.previous = previous
        self.recall = recall
        self.previousRecall = previousRecall
    }

    public static func decode(_ data: Data) throws -> DecisionStats {
        try gatewayPayload(DecisionStats.self, from: data)
    }

    public func rate(_ rating: SpokenRating, in period: Period? = nil) -> StatsRate {
        let period = period ?? current
        guard period.rated >= minimumSamples else { return .tooFew(period.rated) }
        let count = rating == .useful ? period.useful : period.unneeded
        return .value(Double(count) / Double(period.rated), rated: period.rated, of: period.spoken)
    }

    public var spokenTrend: StatsTrend? { Self.trend(Double(current.spoken), Double(previous.spoken)) }

    public func rateTrend(_ rating: SpokenRating) -> StatsTrend? {
        guard case .value(let now, _, _) = rate(rating), case .value(let before, _, _) = rate(rating, in: previous) else { return nil }
        return Self.trend(now, before)
    }

    public var recallTrend: StatsTrend? {
        guard let recall, let previousRecall else { return nil }
        return Self.trend(recall.share, previousRecall.share)
    }

    static func trend(_ now: Double, _ before: Double) -> StatsTrend {
        if abs(now - before) < 0.000_001 { return .same }
        return now > before ? .up : .down
    }
}

public struct OwnerFile: Decodable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Decodable, Sendable, Hashable, CaseIterable, Identifiable {
        case document
        case code
        case web
        case image
        case pdf
        case data
        case other

        public var id: String { rawValue }

        public init(from decoder: any Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
        }
    }

    public enum Origin: String, Decodable, Sendable {
        case uploaded
        case generated
    }

    public enum Section: String, Decodable, Sendable, Hashable, CaseIterable, Identifiable {
        case photos
        case files
        case working

        public var id: String { rawValue }

        public init(from decoder: any Decoder) throws {
            self = Section(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .files
        }
    }

    public let fileId: String
    public let threadId: String
    public let threadTitle: String?
    public let name: String
    public let title: String?
    public let section: Section?
    public let kind: Kind
    public let origin: Origin
    public let mediaType: String
    public let sizeBytes: Int
    public let version: Int
    public let createdAt: Date
    public let deleted: Bool
    public let contentPath: String?
    public var id: String { fileId }

    public init(fileId: String, threadId: String, threadTitle: String?, name: String, title: String? = nil, section: Section? = nil, kind: Kind, origin: Origin, mediaType: String, sizeBytes: Int, version: Int, createdAt: Date, deleted: Bool = false, contentPath: String? = "x") {
        self.fileId = fileId
        self.threadId = threadId
        self.threadTitle = threadTitle
        self.name = name
        self.title = title
        self.section = section
        self.kind = kind
        self.origin = origin
        self.mediaType = mediaType
        self.sizeBytes = sizeBytes
        self.version = version
        self.createdAt = createdAt
        self.deleted = deleted
        self.contentPath = contentPath
    }

    public var canOpen: Bool { !deleted && contentPath != nil }
    public var shownName: String { title ?? name }
}

public struct OwnerFilePage: Decodable, Sendable, Equatable {
    public static let pageLimit = 100

    public let files: [OwnerFile]
    public let nextCursor: String?

    public init(files: [OwnerFile], nextCursor: String?) {
        self.files = files
        self.nextCursor = nextCursor
    }

    public static func decode(_ data: Data) throws -> OwnerFilePage {
        try gatewayPayload(OwnerFilePage.self, from: data)
    }
}

public struct OwnerFileVersions: Decodable, Sendable, Equatable {
    public let versions: [OwnerFile]

    public init(versions: [OwnerFile]) {
        self.versions = versions
    }

    public static func decode(_ data: Data) throws -> OwnerFileVersions {
        try gatewayPayload(OwnerFileVersions.self, from: data)
    }
}

public enum OwnerFileQuery: Hashable, Sendable {
    case section(OwnerFile.Section)
    case search(String)

    public init(section: OwnerFile.Section, search: String) {
        let words = search.trimmingCharacters(in: .whitespacesAndNewlines)
        self = words.isEmpty ? .section(section) : .search(words)
    }

    public var payload: (section: String?, search: String?) {
        switch self {
        case .section(let section): (section.rawValue, nil)
        case .search(let words): (nil, words)
        }
    }
}

public struct OwnerFileGroup: Sendable, Equatable, Identifiable {
    public let date: Date
    public let files: [OwnerFile]
    public var id: Date { date }

    public static func grouping(_ files: [OwnerFile], by component: Calendar.Component, calendar: Calendar = .current) -> [OwnerFileGroup] {
        var groups: [(start: Date, files: [OwnerFile])] = []
        for file in files {
            let start = calendar.dateInterval(of: component, for: file.createdAt)?.start ?? file.createdAt
            if groups.last?.start == start {
                groups[groups.count - 1].files.append(file)
            } else {
                groups.append((start, [file]))
            }
        }
        return groups.map { OwnerFileGroup(date: $0.start, files: $0.files) }
    }
}

public struct OwnerFileDiff: Decodable, Sendable, Equatable {
    public enum Kind: String, Decodable, Sendable {
        case lines
        case sideBySide = "side_by_side"
        case tooLarge = "too_large"
        case unavailable

        public init(from decoder: any Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unavailable
        }
    }

    public enum Change: String, Decodable, Sendable {
        case context
        case added
        case removed
    }

    public struct Part: Decodable, Sendable, Equatable {
        public let text: String
        public let changed: Bool

        public init(text: String, changed: Bool) {
            self.text = text
            self.changed = changed
        }
    }

    public struct Line: Decodable, Sendable, Equatable {
        public let change: Change
        public let oldNumber: Int?
        public let newNumber: Int?
        public let parts: [Part]

        public init(change: Change, oldNumber: Int?, newNumber: Int?, parts: [Part]) {
            self.change = change
            self.oldNumber = oldNumber
            self.newNumber = newNumber
            self.parts = parts
        }

        public var text: String { parts.map(\.text).joined() }
    }

    public struct Hunk: Decodable, Sendable, Equatable {
        public let oldStart: Int
        public let oldLines: Int
        public let newStart: Int
        public let newLines: Int
        public let lines: [Line]

        public init(oldStart: Int, oldLines: Int, newStart: Int, newLines: Int, lines: [Line]) {
            self.oldStart = oldStart
            self.oldLines = oldLines
            self.newStart = newStart
            self.newLines = newLines
            self.lines = lines
        }
    }

    public enum Row: Equatable, Sendable, Identifiable {
        case line(Line)
        case folded(id: Int, count: Int)

        public var id: String {
            switch self {
            case .line(let line): "line-\(line.oldNumber.map(String.init) ?? "")-\(line.newNumber.map(String.init) ?? "")"
            case .folded(let id, _): "fold-\(id)"
            }
        }
    }

    public let fileId: String
    public let after: OwnerFile
    public let before: OwnerFile?
    public let kind: Kind
    public let added: Int
    public let removed: Int
    public let beforeLineCount: Int
    public let afterLineCount: Int
    public let hunks: [Hunk]

    public init(fileId: String, after: OwnerFile, before: OwnerFile?, kind: Kind, added: Int, removed: Int, beforeLineCount: Int, afterLineCount: Int, hunks: [Hunk]) {
        self.fileId = fileId
        self.after = after
        self.before = before
        self.kind = kind
        self.added = added
        self.removed = removed
        self.beforeLineCount = beforeLineCount
        self.afterLineCount = afterLineCount
        self.hunks = hunks
    }

    public static func decode(_ data: Data) throws -> OwnerFileDiff {
        try gatewayPayload(OwnerFileDiff.self, from: data)
    }

    public static func lines(of text: String, count: Int) -> [String]? {
        [text, JSONNode.laidOut(text)].lazy.compactMap { $0?.components(separatedBy: "\n") }.first {
            $0.count - ($0.last == "" ? 1 : 0) == count
        }
    }

    public func rows(expanded: Set<Int>, afterLines: [String]?) -> [Row] {
        guard kind == .lines else { return [] }
        return Self.rows(hunks: hunks, beforeLineCount: beforeLineCount, afterLineCount: afterLineCount, expanded: expanded) { _, newNumber in
            guard let afterLines, afterLines.indices.contains(newNumber - 1) else { return nil }
            return afterLines[newNumber - 1]
        }
    }

    public static func rows(hunks: [Hunk], beforeLineCount: Int, afterLineCount: Int, expanded: Set<Int>, unchanged: (_ oldNumber: Int, _ newNumber: Int) -> String?) -> [Row] {
        var rows: [Row] = []
        var nextNew = 1
        func gap(_ id: Int, upTo end: Int, offset: Int) {
            let count = end - nextNew
            guard count > 0 else { return }
            let texts = expanded.contains(id) ? (nextNew..<end).map { unchanged($0 - offset, $0) } : []
            if !texts.isEmpty, texts.allSatisfy({ $0 != nil }) {
                for (index, number) in (nextNew..<end).enumerated() {
                    let text = texts[index] ?? ""
                    rows.append(.line(Line(change: .context, oldNumber: number - offset, newNumber: number, parts: text.isEmpty ? [] : [Part(text: text, changed: false)])))
                }
            } else {
                rows.append(.folded(id: id, count: count))
            }
        }
        for (index, hunk) in hunks.enumerated() {
            if hunk.newLines > 0 {
                gap(index, upTo: hunk.newStart, offset: hunk.newStart - hunk.oldStart)
            }
            rows += hunk.lines.map { .line($0) }
            nextNew = (hunk.lines.last(where: { $0.newNumber != nil })?.newNumber).map { $0 + 1 } ?? nextNew
        }
        gap(hunks.count, upTo: afterLineCount + 1, offset: afterLineCount - beforeLineCount)
        return rows
    }
}

public struct HeldFile: Decodable, Sendable, Equatable, Identifiable {
    public let path: String
    public let state: String
    public let recoverable: Bool
    public let current: OwnerFile?
    public var id: String { path }

    public init(path: String, state: String, recoverable: Bool, current: OwnerFile?) {
        self.path = path
        self.state = state
        self.recoverable = recoverable
        self.current = current
    }

    public var name: String { current?.name ?? path.split(separator: "/").last.map(String.init) ?? path }
    public var waiting: Bool { state == "pending" }
    public var deleted: Bool { state == "applied" }
}

public struct HeldDeletion: Sendable, Equatable {
    public enum Recovery: Sendable, Equatable {
        case all
        case none([String])
        case some(lost: [String])
    }

    public let files: [HeldFile]
    public let kept: Set<String>

    public init(files: [HeldFile], kept: Set<String> = []) {
        self.files = files
        self.kept = kept.intersection(files.map(\.path))
    }

    public var going: [HeldFile] { files.filter { $0.waiting && !kept.contains($0.path) } }
    public var keptPaths: [String] { files.map(\.path).filter(kept.contains) }

    public var recovery: Recovery? {
        let going = going
        guard !going.isEmpty else { return nil }
        let lost = going.filter { !$0.recoverable }.map(\.name)
        if lost.isEmpty { return .all }
        return lost.count == going.count ? .none(lost) : .some(lost: lost)
    }
}

public struct HeldFileChange: Decodable, Sendable, Equatable {
    public enum Change: String, Decodable, Sendable {
        case modified
        case deleted
    }

    public let approvalRequestId: String
    public let change: Change
    public let state: String
    public let current: OwnerFile?
    public let proposedSizeBytes: Int?
    public let expiresAt: Date
    public let kind: OwnerFileDiff.Kind
    public let added: Int
    public let removed: Int
    public let beforeLineCount: Int
    public let afterLineCount: Int
    public let hunks: [OwnerFileDiff.Hunk]
    public let files: [HeldFile]?

    public init(approvalRequestId: String, change: Change, state: String, current: OwnerFile?, proposedSizeBytes: Int?, expiresAt: Date, kind: OwnerFileDiff.Kind, added: Int, removed: Int, beforeLineCount: Int, afterLineCount: Int, hunks: [OwnerFileDiff.Hunk], files: [HeldFile]? = nil) {
        self.files = files
        self.approvalRequestId = approvalRequestId
        self.change = change
        self.state = state
        self.current = current
        self.proposedSizeBytes = proposedSizeBytes
        self.expiresAt = expiresAt
        self.kind = kind
        self.added = added
        self.removed = removed
        self.beforeLineCount = beforeLineCount
        self.afterLineCount = afterLineCount
        self.hunks = hunks
    }

    public var waiting: Bool { state == "pending" }

    public static func decode(_ data: Data) throws -> HeldFileChange {
        try gatewayPayload(HeldFileChange.self, from: data)
    }

    public func rows(expanded: Set<Int>, beforeLines: [String]?) -> [OwnerFileDiff.Row] {
        guard kind == .lines else { return [] }
        return OwnerFileDiff.rows(hunks: hunks, beforeLineCount: beforeLineCount, afterLineCount: afterLineCount, expanded: expanded) { oldNumber, _ in
            guard let beforeLines, beforeLines.indices.contains(oldNumber - 1) else { return nil }
            return beforeLines[oldNumber - 1]
        }
    }
}
