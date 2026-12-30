import Foundation

public struct HandTrialWalk: Codable, Equatable, Sendable {
    public let left: Int
    public let down: Int

    public init(left: Int, down: Int) {
        self.left = left
        self.down = down
    }
}

public struct HandTrialPointer: Sendable {
    public static let probes = [12, 18, 24, 32, 40, 50, 64, 80, 100, 128, 160, 200, 256, 320, 400]
        .map { HandTrialWalk(left: $0 / 3, down: $0) }
    public static let calibrationSpots = [
        (0.85, 0.20), (0.50, 0.20), (0.15, 0.35), (0.50, 0.50),
        (0.85, 0.65), (0.15, 0.65), (0.50, 0.80), (0.30, 0.50),
    ].map { HandTrialPoint(x: $0.0, y: $0.1) }
    private static let comfortableAdvance = 6.0...16.0
    private static let wantedAdvance = 10.0
    private static let steps = 1...40

    private struct Line {
        let start: Double
        let advance: Double
        func reports(to value: Double) -> Int { max(0, Int(((value - start) / advance).rounded())) }
        func value(at reports: Int) -> Double { start + advance * Double(reports) }
    }

    public private(set) var samples: [(walk: HandTrialWalk, landed: HandTrialPoint)] = []
    private var across: Line
    private var down: Line

    public init(firstWalk: HandTrialWalk, landed: HandTrialPoint, pictureWidth: Double) {
        let advance = landed.y / Double(max(1, firstWalk.down))
        across = Line(start: pictureWidth, advance: -advance)
        down = Line(start: 0, advance: advance)
    }

    public static func betterStep(than step: Int, landed: HandTrialPoint, after walk: HandTrialWalk) -> Int? {
        let advance = landed.y / Double(max(1, walk.down))
        guard advance > 0, !comfortableAdvance.contains(advance) else { return nil }
        let wanted = (Double(step) * wantedAdvance / advance).rounded()
        let better = Int(min(max(wanted, Double(steps.lowerBound)), Double(steps.upperBound)))
        return better == step ? nil : better
    }

    public mutating func landed(_ point: HandTrialPoint, after walk: HandTrialWalk) {
        samples.append((walk, point))
        if let line = Self.fit(samples.map { (Double($0.walk.left), $0.landed.x) }), line.advance < 0 { across = line }
        if let line = Self.fit(samples.map { (Double($0.walk.down), $0.landed.y) }), line.advance > 0 { down = line }
    }

    public func walk(to point: HandTrialPoint) -> HandTrialWalk {
        HandTrialWalk(left: across.reports(to: point.x), down: down.reports(to: point.y))
    }

    public func nudge(from here: HandTrialPoint, to point: HandTrialPoint) -> HandTrialWalk {
        HandTrialWalk(
            left: Int(((point.x - here.x) / across.advance).rounded()),
            down: Int(((point.y - here.y) / down.advance).rounded())
        )
    }

    public func expected(after walk: HandTrialWalk) -> HandTrialPoint {
        HandTrialPoint(x: across.value(at: walk.left), y: down.value(at: walk.down))
    }

    public var worstError: Double {
        samples.map { expected(after: $0.walk).distance(to: $0.landed) }.max() ?? 0
    }

    private static func fit(_ pairs: [(Double, Double)]) -> Line? {
        guard pairs.count >= 3 else { return nil }
        let count = Double(pairs.count)
        let meanX = pairs.reduce(0) { $0 + $1.0 } / count
        let meanY = pairs.reduce(0) { $0 + $1.1 } / count
        let spread = pairs.reduce(0) { $0 + ($1.0 - meanX) * ($1.0 - meanX) }
        guard spread > 0 else { return nil }
        let advance = pairs.reduce(0) { $0 + ($1.0 - meanX) * ($1.1 - meanY) } / spread
        guard advance != 0 else { return nil }
        return Line(start: meanY - advance * meanX, advance: advance)
    }
}
