import Foundation

public enum ProcessLine: Sendable, Equatable {
    public struct Doing: Codable, Sendable, Equatable {
        public enum Activity: String, Codable, Sendable {
            case preparing, thinking, answering, step, stalled
        }

        public let activity: Activity
        public let text: String?
        public let icon: String
        public let startedAt: Date
        public let again: Bool

        public init(activity: Activity, text: String? = nil, icon: String = "", startedAt: Date, again: Bool = false) {
            self.activity = activity
            self.text = text
            self.icon = icon
            self.startedAt = startedAt
            self.again = again
        }
    }

    case queued
    case working(Doing)
    case waiting
    case failed(RunFailure)
    case stopped
    case done

    public var isUnderWay: Bool {
        switch self {
        case .queued, .working, .waiting: true
        case .failed, .stopped, .done: false
        }
    }

    public var isMoving: Bool {
        switch self {
        case .queued, .working: true
        case .waiting, .failed, .stopped, .done: false
        }
    }

    public var isFailed: Bool {
        if case .failed = self { true } else { false }
    }

    public var isAnswering: Bool {
        if case let .working(doing) = self { doing.activity == .answering } else { false }
    }
}

public struct RunFailure: Codable, Sendable, Equatable {
    public struct Refusal: Sendable, Equatable, Decodable {
        public let provider: String
        public let reason: ModelRefusal
        public let httpStatus: Int
        public let detail: String
        public let defaultAlsoRefused: Bool

        public init(provider: String, reason: ModelRefusal, httpStatus: Int, detail: String, defaultAlsoRefused: Bool) {
            self.provider = provider
            self.reason = reason
            self.httpStatus = httpStatus
            self.detail = detail
            self.defaultAlsoRefused = defaultAlsoRefused
        }

        public var link: URL? { ModelRefusal.link(in: detail) }
    }

    public static let unconfirmedCode = "RESULT_UNCONFIRMED"
    public static let recordName = "runtime.failed"

    public let reasonCode: String
    public let triedAgain: Bool

    public init(reasonCode: String, triedAgain: Bool) {
        self.reasonCode = reasonCode
        self.triedAgain = triedAgain
    }

    public var isUnconfirmed: Bool { reasonCode == Self.unconfirmedCode }

    public static func refusal(in records: [ExecutionRecord]) -> Refusal? {
        records
            .filter { $0.kind == .status && $0.name == recordName && $0.phase == .failed }
            .max { $0.sequence < $1.sequence }?
            .output
            .flatMap { $0.data(using: .utf8) }
            .flatMap { try? JSONDecoder().decode(Refusal.self, from: $0) }
    }
}

extension ProcessLine: Codable {
    private enum Kind: String, Codable {
        case queued, working, waiting, failed, stopped, done
    }

    private enum CodingKeys: String, CodingKey {
        case kind, doing
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        switch try container.decode(Kind.self, forKey: .kind) {
        case .queued: self = .queued
        case .working: self = .working(try container.decode(Doing.self, forKey: .doing))
        case .waiting: self = .waiting
        case .failed: self = .failed(try RunFailure(from: decoder))
        case .stopped: self = .stopped
        case .done: self = .done
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(kind, forKey: .kind)
        switch self {
        case let .working(doing): try container.encode(doing, forKey: .doing)
        case let .failed(failure): try failure.encode(to: encoder)
        case .queued, .waiting, .stopped, .done: break
        }
    }

    private var kind: Kind {
        switch self {
        case .queued: .queued
        case .working: .working
        case .waiting: .waiting
        case .failed: .failed
        case .stopped: .stopped
        case .done: .done
        }
    }

    func looksLike(_ other: ProcessLine) -> Bool { kind == other.kind }
}

public struct RoundProgress: Codable, Sendable, Equatable {
    public struct Receipt: Codable, Sendable, Equatable {
        public enum Kind: String, Codable, Sendable {
            case sending, joined, separate
            case waitingForStep = "waiting_for_step"
            case jobDone = "job_done"
        }

        public let kind: Kind
        public let jobRunId: String
        public let jobMessageId: String?
        public let heardAt: Date?

        public init(kind: Kind, jobRunId: String, jobMessageId: String?, heardAt: Date? = nil) {
            self.kind = kind
            self.jobRunId = jobRunId
            self.jobMessageId = jobMessageId
            self.heardAt = heardAt
        }

        public var isOnItsWay: Bool { kind == .sending || kind == .waitingForStep }
    }

    public struct Answer: Codable, Sendable, Equatable {
        public let below: Bool
        public let startedAt: Date

        public init(below: Bool, startedAt: Date) {
            self.below = below
            self.startedAt = startedAt
        }
    }

    public let messageId: String?
    public let forMessageId: String?
    public let receivedAt: Date
    public let startedAt: Date?
    public let waitedForRunId: String?
    public let inBackground: Bool
    public let tookStep: Bool?
    public let line: ProcessLine
    public let receipt: Receipt?
    public let foldedInto: String?
    public let answer: Answer?

    public init(messageId: String?, forMessageId: String?, receivedAt: Date, startedAt: Date? = nil, waitedForRunId: String? = nil, inBackground: Bool = false, tookStep: Bool? = nil, line: ProcessLine, receipt: Receipt? = nil, foldedInto: String? = nil, answer: Answer? = nil) {
        self.messageId = messageId
        self.forMessageId = forMessageId
        self.receivedAt = receivedAt
        self.startedAt = startedAt
        self.waitedForRunId = waitedForRunId
        self.inBackground = inBackground
        self.tookStep = tookStep
        self.line = line
        self.receipt = receipt
        self.foldedInto = foldedInto
        self.answer = answer
    }

    func isNewer(than other: RoundProgress) -> Bool {
        guard case let .working(mine) = line, case let .working(theirs) = other.line else { return false }
        return mine.startedAt > theirs.startedAt
    }
}
