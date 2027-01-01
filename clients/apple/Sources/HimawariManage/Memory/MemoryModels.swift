import Foundation
import HimawariCore

struct Snapshot<Payload: Decodable>: Decodable {
    let payload: Payload
}

public struct MemorySearchHit: Decodable, Sendable, Identifiable, Hashable {
    public let memoryId: String
    public let text: String
    public let category: String
    public let tentative: Bool

    public var id: String { memoryId }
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
        public var origin: String? = nil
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
    public var origin: String? = nil

    public var id: String { memoryId }
}

public enum MemoryOrigin: String, Sendable, Hashable {
    case owner
    case file
    case imported = "import"
    case agent
    case reminder
    case inferred
    case mail
    case web
    case app
    case document
    case perception
    case outside
    case unchecked

    init(named name: String?) {
        self = name.flatMap(Self.init(rawValue:)) ?? .unchecked
    }
}

public struct MemorySummary: Equatable, Sendable {
    public let memories: Int
}

public struct MemoryImport: Decodable, Sendable, Hashable {
    public let batchId: String
    public let source: String
    public let itemCount: Int
    public var fileName: String? = nil
    public let createdAt: String
    public let undone: Bool
}

public struct MemorySourceRecheck: Decodable, Sendable, Hashable {
    public struct Item: Decodable, Sendable, Hashable, Identifiable {
        public let memoryId: String
        public let text: String?
        public let origin: String

        public var id: String { memoryId }
    }

    public let batchId: String
    public let finishedAt: String
    public let undone: Bool
    public let items: [Item]
}

public struct MemoryOverview: Decodable, Sendable {
    public let memories: [MemoryItem]
    public let imports: [MemoryImport]
    public let capturePaused: Bool
    public var changeBatches: [MemoryChangeBatch]? = nil
    public var sourceRechecks: [MemorySourceRecheck]? = nil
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

    public struct Because: Decodable, Sendable, Hashable {
        public let text: String?
        public let trashed: Bool
    }

    public let batchId: String
    public let kind: Kind
    public let finishedAt: String
    public let undone: Bool
    public let items: [Item]
    public var because: Because? = nil

    public var id: String { batchId }
    public var writes: [Item] { items.filter(\.isWrite) }
    public var unsure: [Item] { items.filter { $0.action == .unsure } }
    public var stale: [Item] { items.filter { $0.action == .stale } }
    public var trashedCount: Int { items.filter { $0.action == .trashed }.count }
    public var canUndo: Bool { !writes.isEmpty }
    public var keptAfterUndo: Int { undone ? writes.filter { !$0.undone }.count : 0 }
}

public struct AllowanceBook: Decodable, Sendable {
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

public struct MemoryGroup: Identifiable, Sendable, Equatable {
    public let label: String
    public let items: [MemoryItem]
    public var id: String { label }
}

public struct MemoryTopic: Identifiable, Sendable, Equatable {
    public let category: String
    public let items: [MemoryItem]
    public var id: String { category }
}

public enum MemoryProvenance: Equatable, Sendable {
    case toldBy(date: Date?)
    case inferred
    case imported(source: String?)
    case savedBy(agent: String?)
    case written(in: MemoryOrigin, date: Date?)
}

enum MemoryOrganizer {
    static let ruleCategory = "rule"
    static let otherCategory = "other"

    static func topics(_ memories: [MemoryItem]) -> [MemoryTopic] {
        let kept = Dictionary(grouping: memories.filter { $0.status == "active" }, by: topic)
        let order = [ruleCategory] + ClientCapabilities.memoryCategories.filter { $0 != ruleCategory }
        return order.compactMap { category in
            kept[category].map { MemoryTopic(category: category, items: $0) }
        }
    }

    private static func topic(of item: MemoryItem) -> String {
        ClientCapabilities.memoryCategories.contains(item.category) ? item.category : otherCategory
    }

    static func groups(inTopic items: [MemoryItem]) -> [MemoryGroup] {
        var order: [String] = []
        var buckets: [String: [MemoryItem]] = [:]
        for item in items.sorted(by: { $0.recordedAt > $1.recordedAt }) {
            let label = subCategory(of: item) ?? ""
            if buckets[label] == nil { order.append(label) }
            buckets[label, default: []].append(item)
        }
        let ordered = order.filter(\.isEmpty) + order.filter { !$0.isEmpty }
        return ordered.map { MemoryGroup(label: $0, items: buckets[$0] ?? []) }
    }

    private static func subCategory(of item: MemoryItem) -> String? {
        item.subCategory?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
    }

    static func groups(_ memories: [MemoryItem], categoryLabel: (String) -> String) -> [MemoryGroup] {
        let rulesLabel = categoryLabel(ruleCategory)
        var order: [String] = []
        var buckets: [String: [MemoryItem]] = [:]
        for item in memories where item.status == "active" {
            let label = subCategory(of: item) ?? categoryLabel(item.category)
            if buckets[label] == nil { order.append(label) }
            buckets[label, default: []].append(item)
        }
        let ordered = order.filter { $0 == rulesLabel } + order.filter { $0 != rulesLabel }
        return ordered.map { MemoryGroup(label: $0, items: buckets[$0] ?? []) }
    }

    static func provenance(_ item: MemoryItem, imports: [MemoryImport]) -> MemoryProvenance {
        let origin = MemoryOrigin(named: item.origin)
        let date = Timestamp.parse(item.recordedAt)
        switch origin {
        case .owner: return .toldBy(date: date)
        case .inferred: return .inferred
        case .imported: return .imported(source: batch(of: item, in: imports)?.source)
        case .agent: return .savedBy(agent: item.savedBy)
        case .file, .reminder, .mail, .web, .app, .document, .perception, .outside, .unchecked:
            return .written(in: origin, date: date)
        }
    }

    static func batch(of item: MemoryItem, in imports: [MemoryImport]) -> MemoryImport? {
        item.importBatchId.flatMap { id in imports.first { $0.batchId == id } }
    }
}

public enum MemoryBasis: Equatable, Sendable {
    case said(date: Date?, quote: String?)
    case inferred
    case imported(source: String?)
    case savedBy(agent: String?)
    case written(in: MemoryOrigin, date: Date?, quote: String?)
}

extension MemoryOrganizer {
    static func basis(_ item: MemoryItem, imports: [MemoryImport]) -> MemoryBasis {
        switch provenance(item, imports: imports) {
        case .imported(let source): return .imported(source: source)
        case .inferred: return .inferred
        case .savedBy(let agent): return .savedBy(agent: agent)
        case .toldBy(let date): return .said(date: date, quote: quote(item))
        case .written(let origin, let date): return .written(in: origin, date: date, quote: quote(item))
        }
    }

    private static func quote(_ item: MemoryItem) -> String? {
        item.history.first { $0.quote?.isEmpty == false && ($0.origin == nil || $0.origin == item.origin) }?.quote
    }
}

extension String {
    var nonEmpty: String? { isEmpty ? nil : self }
}
