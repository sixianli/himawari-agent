import Foundation

public struct PhoneErrandLiveState: Codable, Hashable, Sendable {
    public enum Phase: String, Codable, Hashable, Sendable {
        case working
        case watching
        case done
        case stopped
        case resting

        public var canStop: Bool { self != .done && self != .stopped }
        public var isUnderWay: Bool { self == .working || self == .watching }
    }

    public static let longestLine = 80

    public let phase: Phase
    public let line: String

    public init(_ phase: Phase, _ line: String) {
        self.phase = phase
        let words = line.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        self.line = words.count > Self.longestLine ? words.prefix(Self.longestLine - 1) + "…" : words
    }

    public init(over result: PhoneLookUpReport.Result, because: (PhoneErrandEnd) -> String) {
        switch result {
        case let .answer(words): self.init(.done, words)
        case let .stuck(_, words): self.init(.stopped, words)
        case let .ended(end): self.init(.stopped, because(end))
        }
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
