import Foundation

public struct OwedThing: Decodable, Sendable, Equatable, Identifiable {
    public enum Status: String, Decodable, Sendable {
        case owed, asked, doing, done, dropped, outdated
    }

    public struct Request: Decodable, Sendable, Equatable, Identifiable {
        public let messageId: String
        public let threadId: String
        public let saidAt: Date
        public let text: String?
        public let tapped: Bool
        public var id: String { messageId }

        public init(messageId: String, threadId: String, saidAt: Date, text: String?, tapped: Bool = false) {
            self.messageId = messageId
            self.threadId = threadId
            self.saidAt = saidAt
            self.text = text
            self.tapped = tapped
        }
    }

    public struct Question: Decodable, Sendable, Equatable {
        public let threadId: String
        public let messageId: String
        public let optionId: String
        public let options: MessageOptions

        public init(threadId: String, messageId: String, optionId: String, options: MessageOptions) {
            self.threadId = threadId
            self.messageId = messageId
            self.optionId = optionId
            self.options = options
        }

        public var item: MessageOptions.Item? { options.items.first { $0.optionId == optionId } }
    }

    public let itemId: String
    public var status: Status
    public let what: String
    public let missing: String
    public let progress: String
    public let note: String?
    public let requests: [Request]
    public var question: Question?
    public let createdAt: Date
    public let updatedAt: Date
    public var id: String { itemId }

    public init(
        itemId: String,
        status: Status,
        what: String,
        missing: String,
        progress: String,
        note: String? = nil,
        requests: [Request],
        question: Question? = nil,
        createdAt: Date,
        updatedAt: Date
    ) {
        self.itemId = itemId
        self.status = status
        self.what = what
        self.missing = missing
        self.progress = progress
        self.note = note
        self.requests = requests
        self.question = question
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var isWaiting: Bool { status == .owed || status == .asked }
    public var canPutBack: Bool { status == .dropped || status == .outdated }
}

public struct OwedSnapshot: Decodable, Sendable, Equatable {
    public let items: [OwedThing]

    public init(items: [OwedThing]) {
        self.items = items
    }

    public static func decode(_ data: Data) throws -> OwedSnapshot {
        struct Envelope: Decodable { let payload: OwedSnapshot }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        return try decoder.decode(Envelope.self, from: data).payload
    }
}

public struct OwedGroup: Sendable, Equatable, Identifiable {
    public let missing: String
    public let items: [OwedThing]
    public var id: String { missing }
    public var timesRequested: Int { Set(items.flatMap { $0.requests.map(\.messageId) }).count }
}

public enum OwedList {
    public static func ready(_ items: [OwedThing]) -> [OwedThing] {
        items.filter { $0.status == .asked }.sorted { $0.updatedAt > $1.updatedAt }
    }

    public static func groups(_ items: [OwedThing]) -> [OwedGroup] {
        Dictionary(grouping: items.filter { $0.status == .owed }, by: \.missing)
            .map { missing, items in
                OwedGroup(missing: missing, items: items.sorted { ($0.requests.count, $0.createdAt) > ($1.requests.count, $1.createdAt) })
            }
            .sorted { left, right in
                left.timesRequested == right.timesRequested ? left.missing < right.missing : left.timesRequested > right.timesRequested
            }
    }

    public static func past(_ items: [OwedThing]) -> [OwedThing] {
        items.filter { !$0.isWaiting }.sorted { $0.updatedAt > $1.updatedAt }
    }
}
