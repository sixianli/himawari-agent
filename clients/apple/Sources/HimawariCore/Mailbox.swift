import Foundation

private struct MailboxEnvelope<Payload: Decodable>: Decodable {
    let payload: Payload
}

private func mailboxPayload<Payload: Decodable>(_ data: Data) throws -> Payload {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
    return try decoder.decode(MailboxEnvelope<Payload>.self, from: data).payload
}

public struct Mailbox: Decodable, Sendable, Equatable {
    public struct OwnerMailbox: Decodable, Sendable, Equatable, Identifiable {
        public let address: String
        public var id: String { address }

        public init(address: String) {
            self.address = address
        }
    }

    public struct Signature: Decodable, Sendable, Equatable {
        public let onBehalfOf: String?
        public let line: String

        public init(onBehalfOf: String?, line: String) {
            self.onBehalfOf = onBehalfOf
            self.line = line
        }
    }

    public struct Account: Decodable, Sendable, Equatable, Identifiable {
        public let site: String
        public let address: String
        public var closed: Bool
        public let passwordKept: Bool
        public var id: String { address }

        public init(site: String, address: String, closed: Bool, passwordKept: Bool) {
            self.site = site
            self.address = address
            self.closed = closed
            self.passwordKept = passwordKept
        }
    }

    public let address: String
    public var paused: Bool
    public let domain: String
    public let domainExpiresAt: Date?
    public let ownerMailboxes: [OwnerMailbox]
    public var signature: Signature?
    public var accounts: [Account]?

    public init(address: String, paused: Bool, domain: String, domainExpiresAt: Date?, ownerMailboxes: [OwnerMailbox], signature: Signature? = nil, accounts: [Account]? = nil) {
        self.address = address
        self.paused = paused
        self.domain = domain
        self.domainExpiresAt = domainExpiresAt
        self.ownerMailboxes = ownerMailboxes
        self.signature = signature
        self.accounts = accounts
    }

    public static func decode(_ data: Data) throws -> Mailbox { try mailboxPayload(data) }
}

public struct MailboxMail: Decodable, Sendable, Equatable, Identifiable {
    public enum Sender: String, Decodable, Sendable {
        case owner, site, other, himawari, delivery

        public init(from decoder: Decoder) throws {
            self = Sender(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
        }
    }

    public let mailId: String
    public let sender: Sender
    public let from: String?
    public let to: String
    public let subject: String?
    public let receivedAt: Date
    public var id: String { mailId }

    public init(mailId: String, sender: Sender, from: String?, to: String, subject: String?, receivedAt: Date) {
        self.mailId = mailId
        self.sender = sender
        self.from = from
        self.to = to
        self.subject = subject
        self.receivedAt = receivedAt
    }
}

public enum MailboxDirection: String, Sendable, Hashable {
    case received, sent
}

public struct MailboxMails: Decodable, Sendable, Equatable {
    public let mails: [MailboxMail]
    public let more: String?

    public init(mails: [MailboxMail], more: String?) {
        self.mails = mails
        self.more = more
    }

    public static func decode(_ data: Data) throws -> MailboxMails { try mailboxPayload(data) }
}

public struct MailboxLetter: Decodable, Sendable, Equatable {
    public struct File: Decodable, Sendable, Equatable {
        public let name: String
        public let bytes: Int

        public init(name: String, bytes: Int) {
            self.name = name
            self.bytes = bytes
        }
    }

    public static let pieceLimit = 2000

    public let mail: MailboxMail
    public let text: String?
    public let complete: Bool
    public let files: [File]

    private enum CodingKeys: String, CodingKey {
        case text, complete, files
    }

    public init(from decoder: Decoder) throws {
        mail = try MailboxMail(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        text = try values.decodeIfPresent(String.self, forKey: .text)
        complete = try values.decode(Bool.self, forKey: .complete)
        files = try values.decode([File].self, forKey: .files)
    }

    public init(mail: MailboxMail, text: String?, complete: Bool = true, files: [File] = []) {
        self.mail = mail
        self.text = text
        self.complete = complete
        self.files = files
    }

    public static func decode(_ data: Data) throws -> MailboxLetter { try mailboxPayload(data) }

    public static func pieces(_ text: String, limit: Int = pieceLimit) -> [String] {
        guard !text.isEmpty else { return [] }
        var pieces: [String] = []
        var piece: String?
        var count = 0
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            var rest = line
            if let started = piece, count + 1 + rest.count <= limit {
                piece = started + "\n" + rest
                count += 1 + rest.count
                continue
            }
            if let started = piece { pieces.append(started) }
            while rest.count > limit {
                pieces.append(String(rest.prefix(limit)))
                rest = rest.dropFirst(limit)
            }
            piece = String(rest)
            count = rest.count
        }
        if let piece { pieces.append(piece) }
        return pieces
    }
}
