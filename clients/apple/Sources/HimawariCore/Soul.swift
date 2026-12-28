import Foundation

public struct SoulChange: Codable, Sendable, Equatable {
    public let before: String?
    public let after: String?

    public init(before: String?, after: String?) {
        self.before = before
        self.after = after
    }
}

public struct SoulNotice: Codable, Sendable, Equatable, Identifiable {
    public let version: Int
    public let current: Bool
    public let changes: [SoulChange]

    public var id: Int { version }
    public var canUndo: Bool { current && version > 1 }

    public init(version: Int, current: Bool, changes: [SoulChange]) {
        self.version = version
        self.current = current
        self.changes = changes
    }
}

public struct SoulQuote: Decodable, Sendable, Equatable {
    public let text: String
    public let saidAt: Date?

    public init(text: String, saidAt: Date?) {
        self.text = text
        self.saidAt = saidAt
    }
}

public enum SoulSource: String, Decodable, Sendable {
    case factory
    case ownerEdit = "owner_edit"
    case chat
    case proposal
    case restored
}

public struct SoulVersion: Decodable, Sendable, Equatable, Identifiable {
    public let version: Int
    public let source: SoulSource
    public let restoredFrom: Int?
    public let createdAt: Date
    public let current: Bool

    public var id: Int { version }

    public init(version: Int, source: SoulSource, restoredFrom: Int? = nil, createdAt: Date, current: Bool) {
        self.version = version
        self.source = source
        self.restoredFrom = restoredFrom
        self.createdAt = createdAt
        self.current = current
    }
}

public struct SoulProposal: Decodable, Sendable, Equatable {
    public let approvalId: String?
    public let changes: [SoulChange]

    public init(approvalId: String?, changes: [SoulChange]) {
        self.approvalId = approvalId
        self.changes = changes
    }
}

public struct SoulSnapshot: Decodable, Sendable, Equatable {
    public let version: Int
    public let text: String
    public let maximumCharacters: Int
    public let versions: [SoulVersion]
    public let proposal: SoulProposal?

    public init(version: Int, text: String, maximumCharacters: Int, versions: [SoulVersion], proposal: SoulProposal? = nil) {
        self.version = version
        self.text = text
        self.maximumCharacters = maximumCharacters
        self.versions = versions
        self.proposal = proposal
    }

    public static func decode(_ data: Data) throws -> SoulSnapshot {
        try gatewayPayload(SoulSnapshot.self, from: data)
    }
}

public struct SoulVersionDetail: Decodable, Sendable, Equatable {
    public let version: Int
    public let source: SoulSource
    public let restoredFrom: Int?
    public let createdAt: Date
    public let current: Bool
    public let text: String
    public let changes: [SoulChange]
    public let quotes: [SoulQuote]

    public init(_ item: SoulVersion, text: String, changes: [SoulChange], quotes: [SoulQuote] = []) {
        version = item.version
        source = item.source
        restoredFrom = item.restoredFrom
        createdAt = item.createdAt
        current = item.current
        self.text = text
        self.changes = changes
        self.quotes = quotes
    }

    public static func decode(_ data: Data) throws -> SoulVersionDetail {
        try gatewayPayload(SoulVersionDetail.self, from: data)
    }
}

public struct SoulPart: Equatable, Sendable {
    public let heading: String?
    public let lines: [String]

    public init(heading: String?, lines: [String]) {
        self.heading = heading
        self.lines = lines
    }

    private static let sentenceEnds: Set<Character> = ["。", "！", "？", "；", "，", "：", ".", "!", "?", ";", ",", ":"]

    public static func parts(of text: String) -> [SoulPart] {
        var blocks: [[String]] = [[]]
        for raw in text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty {
                if !blocks[blocks.count - 1].isEmpty { blocks.append([]) }
            } else {
                blocks[blocks.count - 1].append(line)
            }
        }
        return blocks.filter { !$0.isEmpty }.map { block in
            guard block.count > 1, let first = block.first, let last = first.last, !sentenceEnds.contains(last) else {
                return SoulPart(heading: nil, lines: block)
            }
            return SoulPart(heading: first, lines: Array(block.dropFirst()))
        }
    }
}

public struct SoulDraft: Equatable, Sendable {
    public let text: String
    public let maximumCharacters: Int

    public init(text: String, maximumCharacters: Int) {
        self.text = text
        self.maximumCharacters = maximumCharacters
    }

    public var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    public var count: Int { trimmed.unicodeScalars.count }
    public var over: Int { max(0, count - maximumCharacters) }

    public func canSave(over saved: String) -> Bool {
        count > 0 && over == 0 && trimmed != saved
    }
}
