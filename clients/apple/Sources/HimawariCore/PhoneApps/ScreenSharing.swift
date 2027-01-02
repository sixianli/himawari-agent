import Foundation

public struct ScreenSharing: Sendable, Equatable {
    public static let unusedAtMost: TimeInterval = 24 * 60 * 60

    public let began: Date
    public private(set) var lastUsed: Date
    public private(set) var errands = 0

    public init(began: Date) {
        self.began = began
        lastUsed = began
    }

    public mutating func used(at moment: Date) {
        lastUsed = moment
        errands += 1
    }

    public var endsUnusedAt: Date { lastUsed.addingTimeInterval(Self.unusedAtMost) }

    public func ended(at moment: Date, why: String) -> EndedScreenSharing {
        EndedScreenSharing(minutes: Int(max(0, moment.timeIntervalSince(began)) / 60), errands: errands, why: why)
    }
}

public struct EndedScreenSharing: Codable, Sendable, Equatable {
    static let longestWhy = 60

    public let minutes: Int
    public let errands: Int
    public let why: String

    public init(minutes: Int, errands: Int, why: String) {
        self.minutes = minutes
        self.errands = errands
        self.why = String(why.filter { $0.isASCII && ($0.isLetter || $0.isNumber || " -.".contains($0)) }.prefix(Self.longestWhy))
    }
}

public struct PhoneErrandSharingNumbers: Encodable, Sendable, Equatable {
    public let again: Bool
    public let proven: Bool
    public let earlier: EndedScreenSharing?

    public init(again: Bool, proven: Bool, earlier: EndedScreenSharing?) {
        self.again = again
        self.proven = proven
        self.earlier = earlier
    }

    private enum Key: String, CodingKey {
        case again, proven, earlierMinutes, earlierErrands, earlierEnd
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: Key.self)
        try values.encode(again, forKey: .again)
        try values.encode(proven, forKey: .proven)
        try values.encode(earlier?.minutes, forKey: .earlierMinutes)
        try values.encode(earlier?.errands, forKey: .earlierErrands)
        try values.encode(earlier.flatMap { $0.why.isEmpty ? nil : $0.why }, forKey: .earlierEnd)
    }
}
