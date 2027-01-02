import Foundation

public struct StandbyFact: Codable, Sendable, Equatable {
    public enum What: String, Codable, Sendable {
        case woke
        case nearly
        case callOver = "call_over"
        case interrupted
        case cameBack = "came_back"
        case stopped
        case hour
        case openedByAction = "opened_by_action"
    }

    public enum Why: String, Codable, Sendable {
        case owner
        case microphone
        case lowPower = "low_power"
        case hot
        case notAllowed = "not_allowed"
        case notOpened = "not_opened"
        case opened

        public init(_ trouble: StandbyTrouble) {
            self = switch trouble {
            case .microphone: .microphone
            case .notAllowed: .notAllowed
            case .lowPower: .lowPower
            case .hot: .hot
            }
        }
    }

    public let at: String
    public let what: What
    public var mic: StandbyMicrophone?
    public var ears: Bool?
    public var locked: Bool?
    public var confidence: Int?
    public var muffled: Int?
    public var chimeMs: Int?
    public var afterNearlyMs: Int?
    public var sentences: Int?
    public var listenedSeconds: Int?
    public var judgedSeconds: Int?
    public var batteryPermille: Int?
    public var charging: Bool?
    public var why: Why?

    public init(_ what: What, at: Date) {
        self.what = what
        self.at = at.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}

public struct StandbyLog: Codable, Sendable, Equatable {
    public static let sentAtOnce = 200
    public static let keeps = 2_000

    public private(set) var waiting: [StandbyFact] = []

    public init() {}

    public mutating func note(_ fact: StandbyFact) {
        waiting.append(fact)
        if waiting.count > Self.keeps { waiting.removeFirst(waiting.count - Self.keeps) }
    }

    public var next: [StandbyFact] { Array(waiting.prefix(Self.sentAtOnce)) }

    public mutating func sent(_ facts: [StandbyFact]) {
        guard waiting.starts(with: facts) else { return }
        waiting.removeFirst(facts.count)
    }
}

extension DeviceAPI {
    public func send(_ facts: [StandbyFact]) async throws {
        struct Body: Encodable { let facts: [StandbyFact] }
        let body = try JSONEncoder().encode(Body(facts: facts))
        _ = try await http.send(DeviceRequest(method: "POST", path: "standby/facts", body: body))
    }
}
