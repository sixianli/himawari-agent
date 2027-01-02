import Foundation

public struct PhoneErrandLiveState: Codable, Hashable, Sendable {
    public enum Phase: String, Codable, Hashable, Sendable {
        case working
        case watching
        case yours
        case done
        case stopped
        case resting

        public var canStop: Bool { isUnderWay || self == .resting }
        public var isUnderWay: Bool { self == .working || self == .watching }
    }

    public static let longestLine = 80
    public static let keptAfter: TimeInterval = 600
    static let readyToPay = "ready_to_pay"

    public let phase: Phase
    public let line: String
    public let step: Int?

    public init(_ phase: Phase, _ line: String, step: Int? = nil) {
        self.phase = phase
        self.step = step
        let words = line.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        self.line = words.count > Self.longestLine ? words.prefix(Self.longestLine - 1) + "…" : words
    }

    public init(over result: PhoneLookUpReport.Result, because: (PhoneErrandEnd) -> String) {
        switch result {
        case let .answer(words): self.init(.done, words)
        case let .stuck(why, words): self.init(why == Self.readyToPay ? .yours : .stopped, words)
        case let .ended(end): self.init(.stopped, because(end))
        }
    }

    public func moved(to line: String, watching: Bool) -> PhoneErrandLiveState {
        let said = PhoneErrandLiveState(watching ? .watching : .working, line, step: step)
        guard watching, phase != said.phase || self.line != said.line else { return said }
        return PhoneErrandLiveState(said.phase, line, step: (step ?? 0) + 1)
    }
}

public enum PhoneErrandCardNews: Sendable, Equatable {
    case shown
    case turnedOff
    case takenAway
    case failed(String)

    static let longestReason = 40

    public var isShown: Bool { self == .shown }

    public var told: String {
        switch self {
        case .shown: "shown"
        case .turnedOff: "off"
        case .takenAway: "taken away"
        case let .failed(reason):
            "failed " + String(reason.filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(Self.longestReason))
        }
    }
}
