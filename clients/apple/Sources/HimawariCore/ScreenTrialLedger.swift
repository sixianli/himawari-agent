import Foundation

public struct ScreenTrialLedger: Codable, Equatable, Sendable {
    public static let goalSeconds: TimeInterval = 600
    public static let longestPause: TimeInterval = 3
    public static let arrivalLimit: TimeInterval = 1
    public static let readingStarts: TimeInterval = 480
    public static let readingEvery = 5

    public enum Ending: String, Codable, Sendable {
        case finished
        case stoppedByOwner
        case stoppedBySystem
        case neverClosed
    }

    public enum Verdict: Equatable, Sendable {
        case passed
        case failed([Shortfall])
    }

    public enum Shortfall: Equatable, Sendable {
        case tooShort(TimeInterval)
        case paused(TimeInterval)
        case lost(Int)
        case late(Int)
    }

    public let startedAt: Date
    public private(set) var lastTickAt: Date
    public private(set) var ending: Ending?
    public private(set) var endingDetail: String?
    public private(set) var longestGap: TimeInterval = 0
    public private(set) var pauses = 0
    public private(set) var changedFrames = 0
    public private(set) var sent = 0
    public private(set) var pictures = 0
    public private(set) var arrivals: [TimeInterval] = []
    public private(set) var lost = 0
    public private(set) var lostReasons: [String: Int] = [:]
    public private(set) var bytes = 0
    public private(set) var width = 0
    public private(set) var height = 0
    public private(set) var lowestFreeMemory: Int?
    public private(set) var readings: [TimeInterval] = []
    public private(set) var readingFailures = 0

    public init(startedAt: Date) {
        self.startedAt = startedAt
        lastTickAt = startedAt
    }

    public var seconds: TimeInterval { lastTickAt.timeIntervalSince(startedAt) }
    public var reachedGoal: Bool { seconds >= Self.goalSeconds }
    public var late: Int { arrivals.count { $0 > Self.arrivalLimit } }
    public var readsNextPicture: Bool { seconds >= Self.readingStarts && pictures.isMultiple(of: Self.readingEvery) }
    public var averageBytes: Int { pictures == 0 ? 0 : bytes / pictures }

    public mutating func tick(at now: Date, freeMemory: Int? = nil) {
        guard ending == nil else { return }
        let gap = now.timeIntervalSince(lastTickAt)
        longestGap = max(longestGap, gap)
        if gap > Self.longestPause { pauses += 1 }
        lastTickAt = now
        if let freeMemory { lowestFreeMemory = min(lowestFreeMemory ?? freeMemory, freeMemory) }
    }

    public mutating func sending(bytes count: Int, width: Int, height: Int, changed: Bool) {
        sent += 1
        pictures += 1
        bytes += count
        self.width = width
        self.height = height
        if changed { changedFrames += 1 }
    }

    public mutating func arrived(after seconds: TimeInterval) {
        arrivals.append(seconds)
    }

    public mutating func read(in seconds: TimeInterval?) {
        if let seconds { readings.append(seconds) } else { readingFailures += 1 }
    }

    public mutating func couldNotSend(_ reason: String) {
        sent += 1
        lost(reason)
    }

    public mutating func lost(_ reason: String) {
        lost += 1
        lostReasons[reason, default: 0] += 1
    }

    public mutating func end(_ ending: Ending, at now: Date, detail: String? = nil) {
        guard self.ending == nil else { return }
        if ending != .neverClosed { tick(at: now) }
        self.ending = ending
        endingDetail = detail
    }

    public func arrival(percentile: Double) -> TimeInterval? { Self.nearestRank(percentile, of: arrivals) }
    public func reading(percentile: Double) -> TimeInterval? { Self.nearestRank(percentile, of: readings) }

    private static func nearestRank(_ percentile: Double, of values: [TimeInterval]) -> TimeInterval? {
        guard !values.isEmpty else { return nil }
        let sorted = values.sorted()
        let rank = Int((percentile / 100 * Double(sorted.count)).rounded(.up))
        return sorted[min(max(rank, 1), sorted.count) - 1]
    }

    public var verdict: Verdict {
        var shortfalls: [Shortfall] = []
        if !reachedGoal { shortfalls.append(.tooShort(seconds)) }
        if longestGap > Self.longestPause { shortfalls.append(.paused(longestGap)) }
        let missing = sent - arrivals.count
        if sent == 0 || missing > 0 { shortfalls.append(.lost(missing)) }
        if late > 0 { shortfalls.append(.late(late)) }
        return shortfalls.isEmpty ? .passed : .failed(shortfalls)
    }
}
