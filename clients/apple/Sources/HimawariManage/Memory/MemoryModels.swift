import Foundation

struct Snapshot<Payload: Decodable>: Decodable {
    let payload: Payload
}

public struct MemorySearchHit: Decodable, Sendable, Identifiable, Hashable {
    public let kind: String
    public let memoryId: String
    public let ruleId: String?
    public let text: String
    public let category: String
    public let tentative: Bool

    public var id: String { "\(kind):\(memoryId)" }
    public var isRule: Bool { kind == "rule" }
}

struct MemorySearchSnapshot: Decodable {
    let results: [MemorySearchHit]
}

public struct MemoryItem: Decodable, Sendable, Identifiable, Hashable {
    public struct History: Decodable, Sendable, Hashable {
        public let historyId: Int
        public let kind: String
        public let text: String
        public let quote: String?
        public let sourceThreadId: String?
        public let sourceDeleted: Bool
        public let at: String
    }

    public let memoryId: String
    public let revision: Int
    public let text: String
    public let dataClassification: String?
    public let inference: Bool
    public let sourceThreadId: String?
    public let sourceRefs: [String]
    public let category: String
    public let subCategory: String?
    public let status: String
    public let recordedAt: String
    public var updatedAt: String? = nil
    public let lastUsedAt: String?
    public let importBatchId: String?
    public let history: [History]
    public var savedBy: String? = nil

    public var id: String { memoryId }
}

public struct MemorySummary: Equatable, Sendable {
    public let memories: Int
}

public struct MemoryImport: Decodable, Sendable, Hashable {
    public let batchId: String
    public let source: String
}

public struct MemoryOverview: Decodable, Sendable {
    public let memories: [MemoryItem]
    public let imports: [MemoryImport]
    public let capturePaused: Bool
    public var changeBatches: [MemoryChangeBatch]? = nil
}

public struct MemoryChangeBatch: Decodable, Sendable, Hashable, Identifiable {
    public enum Kind: String, Decodable, Sendable {
        case dream
        case cascade
    }

    public struct Item: Decodable, Sendable, Hashable {
        public enum Action: String, Decodable, Sendable {
            case created
            case updated
            case trashed
            case stale
            case unsure
        }

        public let memoryId: String
        public let action: Action
        public let text: String?
        public let beforeText: String?
        public let undone: Bool

        public var isWrite: Bool { action == .created || action == .updated || action == .trashed }
    }

    public struct Rule: Decodable, Sendable, Hashable {
        public enum Action: String, Decodable, Sendable {
            case updated
            case suspended
            case unsure
        }

        public let ruleId: String
        public let action: Action
        public let summary: String
        public let beforeSummary: String?
        public let undone: Bool

        public var isWrite: Bool { action != .unsure }
    }

    public struct Because: Decodable, Sendable, Hashable {
        public let text: String?
        public let trashed: Bool
    }

    public let batchId: String
    public let kind: Kind
    public let finishedAt: String
    public let undone: Bool
    public let items: [Item]
    public var rules: [Rule]? = nil
    public var because: Because? = nil

    public var id: String { batchId }
    public var writes: [Item] { items.filter(\.isWrite) }
    public var unsure: [Item] { items.filter { $0.action == .unsure } }
    public var stale: [Item] { items.filter { $0.action == .stale } }
    public var trashedCount: Int { items.filter { $0.action == .trashed }.count }
    public var ruleWrites: [Rule] { (rules ?? []).filter(\.isWrite) }
    public var rulesUnsure: [Rule] { (rules ?? []).filter { $0.action == .unsure } }
    public var canUndo: Bool { !writes.isEmpty || !ruleWrites.isEmpty }
    public var keptAfterUndo: Int {
        undone ? writes.filter { !$0.undone }.count + ruleWrites.filter { !$0.undone }.count : 0
    }
}

public struct RuleSummary: Decodable, Sendable, Identifiable, Hashable {
    public let ruleId: String
    public let type: String
    public let summary: String
    public let status: String
    public let enforced: Bool
    public let updatedAt: String
    public let quote: String?
    public let changes: Int?
    public let lastUsed: RuleUse?
    public let quoteSuperseded: Bool?
    public let quoteLatestMemoryId: String?
    public let sourceMemoryId: String?

    public var id: String { ruleId }
}

public struct RuleUse: Decodable, Sendable, Hashable {
    public let at: String
    public let kind: String
    public let decisionId: String
}

public struct RuleBook: Decodable, Sendable {
    public let rules: [RuleSummary]
    public var allowances: [OwnerAllowance]? = nil
    public var allowanceDays: Int? = nil
}

public struct OwnerAllowance: Decodable, Sendable, Hashable, Identifiable {
    public let allowanceId: String
    public let allowFor: String
    public let title: String
    public let operation: String
    public let threadId: String?
    public let threadTitle: String?
    public let expiresAt: String?
    public let createdAt: String

    public var id: String { allowanceId }

    public enum Term: String, CaseIterable, Sendable {
        case always
        case days
        case thisTask = "this_task"
        case other
    }

    public var term: Term { Term(rawValue: allowFor) ?? .other }
}

public struct AllowanceGroup: Identifiable, Sendable, Equatable {
    public let term: OwnerAllowance.Term
    public let allowances: [OwnerAllowance]
    public var id: String { term.rawValue }
}

public enum MemoryEntry: Identifiable, Sendable, Equatable {
    case memory(MemoryItem)
    case rule(RuleSummary)

    public var id: String {
        switch self {
        case .memory(let item): "memory:\(item.memoryId)"
        case .rule(let rule): "rule:\(rule.ruleId)"
        }
    }

    public var memoryId: String? {
        switch self {
        case .memory(let item): item.memoryId
        case .rule(let rule): rule.sourceMemoryId
        }
    }
}

public struct MemoryGroup: Identifiable, Sendable, Equatable {
    public let label: String
    public let items: [MemoryEntry]
    public var id: String { label }
}

public enum MemoryProvenance: Equatable, Sendable {
    case toldBy(date: Date?)
    case inferred
    case imported(source: String)
    case savedBy(agent: String)
}

enum MemoryOrganizer {
    static func groups(_ memories: [MemoryItem], rules: [RuleSummary] = [], categoryLabel: (String) -> String) -> [MemoryGroup] {
        let rulesByMemory = Dictionary(
            rules.compactMap { rule in rule.sourceMemoryId.map { ($0, rule) } },
            uniquingKeysWith: { first, _ in first }
        )
        let rulesLabel = categoryLabel("rule")
        var order: [String] = []
        var buckets: [String: [MemoryEntry]] = [:]
        var placed = Set<String>()
        func add(_ entry: MemoryEntry, to label: String) {
            if buckets[label] == nil { order.append(label) }
            buckets[label, default: []].append(entry)
        }
        for item in memories where item.status == "active" {
            let label = item.subCategory?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
                ?? categoryLabel(item.category)
            if let rule = rulesByMemory[item.memoryId], !placed.contains(rule.ruleId) {
                placed.insert(rule.ruleId)
                add(.rule(rule), to: label)
            } else {
                add(.memory(item), to: label)
            }
        }
        for rule in rules where !placed.contains(rule.ruleId) {
            add(.rule(rule), to: rulesLabel)
        }
        let ordered = order.filter { $0 == rulesLabel } + order.filter { $0 != rulesLabel }
        return ordered.map { MemoryGroup(label: $0, items: buckets[$0] ?? []) }
    }

    static func provenance(_ item: MemoryItem, imports: [MemoryImport]) -> MemoryProvenance {
        if let batch = item.importBatchId, let source = imports.first(where: { $0.batchId == batch })?.source {
            return .imported(source: source)
        }
        if let agent = item.savedBy { return .savedBy(agent: agent) }
        if item.inference { return .inferred }
        return .toldBy(date: Timestamp.parse(item.recordedAt))
    }
}

public enum MemoryBasis: Equatable, Sendable {
    case said(date: Date?, quote: String?)
    case inferred
    case imported(source: String)
    case savedBy(agent: String)
}

extension MemoryOrganizer {
    static func basis(_ item: MemoryItem, imports: [MemoryImport]) -> MemoryBasis {
        switch provenance(item, imports: imports) {
        case .imported(let source): return .imported(source: source)
        case .inferred: return .inferred
        case .savedBy(let agent): return .savedBy(agent: agent)
        case .toldBy(let date):
            let quote = item.history.first { $0.quote?.isEmpty == false }?.quote
            return .said(date: date, quote: quote)
        }
    }
}

enum Timestamp {
    private static let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let whole = Date.ISO8601FormatStyle()

    static func parse(_ value: String) -> Date? {
        (try? precise.parse(value)) ?? (try? whole.parse(value))
    }
}

extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}

struct RuleFact: Equatable {
    let title: String
    let detail: String?
    var note: String? = nil
    var opensMemory: String? = nil
}

enum RuleFacts {
    static func rows(_ rule: RuleSummary, now: Date = Date(), calendar: Calendar = .current) -> [RuleFact] {
        var rows: [RuleFact] = []
        if rule.status == "needs_review" || !rule.enforced {
            rows.append(RuleFact(title: M.ruleState(rule), detail: nil))
        }
        if let quote = rule.quote?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
           rule.quoteSuperseded == true || quote != rule.summary.trimmingCharacters(in: .whitespacesAndNewlines) {
            if rule.quoteSuperseded == true {
                rows.append(RuleFact(title: M.yourWords, detail: M.quoted(quote), note: M.quoteChangedLater, opensMemory: rule.quoteLatestMemoryId))
            } else {
                rows.append(RuleFact(title: M.yourWords, detail: M.quoted(quote)))
            }
        }
        if let used = rule.lastUsed, let at = Timestamp.parse(used.at) {
            rows.append(RuleFact(title: M.lastUsedRule, detail: M.dayAndTime(at, now: now, calendar: calendar)))
        }
        if let changes = rule.changes, changes > 0 {
            rows.append(RuleFact(title: M.changedTimes(changes), detail: Timestamp.parse(rule.updatedAt).map(M.shortDate)))
        }
        return rows
    }
}
