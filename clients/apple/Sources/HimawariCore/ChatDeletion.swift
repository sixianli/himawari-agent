import Foundation

public struct ChatDeletionPreview: Decodable, Sendable, Equatable {
    public struct Memory: Decodable, Sendable, Equatable, Identifiable {
        public let memoryId: String
        public let text: String
        public var id: String { memoryId }
    }

    public struct File: Decodable, Sendable, Equatable {
        public let name: String
        public let kind: String
        public let sizeBytes: Int
    }

    public struct Kept: Decodable, Sendable, Equatable {
        public let kind: String
        public let text: String
    }

    public let rounds: Int
    public let running: Bool
    public let memories: [Memory]
    public let files: [File]
    public let kept: [Kept]
    public let trashDays: Int
}

public struct ChatMention: Decodable, Sendable, Equatable, Identifiable {
    public let threadId: String
    public let messageIds: [String]
    public let saidAt: String
    public let quote: String
    public var id: String { messageIds.first ?? saidAt }
}

public struct TrashedChat: Decodable, Sendable, Equatable, Hashable, Identifiable {
    public let deletionId: String
    public let threadId: String
    public let rounds: Int
    public let memories: Int
    public let files: Int
    public let saidFrom: String
    public let saidUntil: String
    public let deletedAt: String
    public let purgeAt: String
    public var id: String { deletionId }
}

public struct ChatRoundPick: Sendable, Equatable, Identifiable {
    public let id: String
    public let threadId: String
    public let messageIds: [String]
    public let from: Int

    public init?(id: String = ChatRounds.newDeletionId(), threadId: String, rounds: Set<String>, messages: [ThreadMessage]) {
        let chosen = ChatRounds.firstMessages(of: rounds, in: messages)
        guard let first = chosen.first else { return nil }
        self.id = id
        self.threadId = threadId
        messageIds = chosen.map(\.messageId)
        from = first.sequence
    }
}

public struct ChatDays: Decodable, Sendable, Equatable {
    public struct Day: Decodable, Sendable, Equatable, Identifiable {
        public let date: String
        public let rounds: Int
        public var id: String { date }
    }

    public let days: [Day]
    public let timeZone: String
    public let generatedAt: String
}

public struct ChatDayPick: Sendable, Equatable, Identifiable {
    public let id: String
    public let dates: [String]
    public let timeZone: String
    public let until: String
    public let rounds: Int

    public init?(id: String = ChatRounds.newDeletionId(), dates: Set<String>, of list: ChatDays) {
        let chosen = list.days.filter { dates.contains($0.date) }
        guard !chosen.isEmpty else { return nil }
        self.id = id
        self.dates = chosen.map(\.date)
        timeZone = list.timeZone
        until = list.generatedAt
        rounds = chosen.reduce(0) { $0 + $1.rounds }
    }
}

public enum ChatDeletionPick: Sendable, Equatable {
    case rounds(ChatRoundPick)
    case days(ChatDayPick)

    public var id: String {
        switch self {
        case .rounds(let pick): pick.id
        case .days(let pick): pick.id
        }
    }
}

public struct DeletedRounds: Sendable, Equatable {
    public let pick: ChatRoundPick
    public let rounds: Int

    public init(pick: ChatRoundPick, rounds: Int) {
        self.pick = pick
        self.rounds = rounds
    }

    public func isGone(from messages: [ThreadMessage]) -> Bool {
        let deleted = Set(pick.messageIds)
        return !messages.contains { deleted.contains($0.messageId) }
    }
}

public enum ChatRounds {
    public static func id(of message: ThreadMessage) -> String {
        message.runId ?? message.messageId
    }

    public static func firstMessages(of rounds: Set<String>, in messages: [ThreadMessage]) -> [ThreadMessage] {
        var left = rounds
        return messages.filter { left.remove(id(of: $0)) != nil }
    }

    public static func newDeletionId() -> String {
        let random = withUnsafeBytes(of: UUID().uuid) { Data($0) }
        let text = random.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "chat-deletion:\(text)"
    }
}
