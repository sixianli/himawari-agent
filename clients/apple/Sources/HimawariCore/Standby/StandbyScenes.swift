import Foundation

public enum StandbyScene: String, Codable, Sendable, CaseIterable {
    case ears
    case pocket
    case table

    public var line: Double { self == .ears ? 0.95 : 0.90 }
}

public struct StandbyExam: Codable, Sendable, Equatable {
    public let call: Float
    public let nearly: Float
    public let pocketBelow: Int
    public let woke: [String: Double]

    public var bars: NameEar.Bars { NameEar.Bars(call: call, nearly: nearly) }

    public static func read(_ data: Data) throws -> StandbyExam { try JSONDecoder().decode(StandbyExam.self, from: data) }

    public func passed(_ scene: StandbyScene) -> Bool {
        (woke[scene.rawValue] ?? 0) >= scene.line
    }

    public func scene(ears: Bool, muffled: Int) -> StandbyScene {
        ears ? .ears : muffled <= pocketBelow ? .pocket : .table
    }
}

public struct StandbyRecord: Codable, Sendable, Equatable {
    public struct Count: Codable, Sendable, Equatable {
        public var calls = 0
        public var repeated = 0

        public init() {}
    }

    public enum Reading: Sendable, Equatable {
        case notYet
        case works(Double)
        case notReliable
    }

    public static let enoughCalls = 20
    public static let repeatsWithin: TimeInterval = 15

    public private(set) var counts: [String: Count] = [:]
    private var missedAt: Date?

    public init() {}

    public mutating func nearly(at now: Date) { missedAt = now }

    @discardableResult
    public mutating func woke(_ scene: StandbyScene, at now: Date) -> TimeInterval? {
        let since = missedAt.map { now.timeIntervalSince($0) }.flatMap { (0 ... Self.repeatsWithin).contains($0) ? $0 : nil }
        missedAt = nil
        var count = counts[scene.rawValue] ?? Count()
        count.calls += 1
        if since != nil { count.repeated += 1 }
        counts[scene.rawValue] = count
        return since
    }

    public func reading(_ scene: StandbyScene, exam: StandbyExam) -> Reading {
        guard exam.passed(scene) else { return .notReliable }
        guard let count = counts[scene.rawValue], count.calls >= Self.enoughCalls else { return .notYet }
        let firstTime = Double(count.calls - count.repeated) / Double(count.calls)
        return firstTime >= scene.line ? .works(firstTime) : .notReliable
    }
}
