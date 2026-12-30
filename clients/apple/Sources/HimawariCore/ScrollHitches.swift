import Foundation

public struct ScrollHitchSample: Codable, Equatable, Sendable {
    public let screen: String
    public let periodStart: Date
    public let periodEnd: Date
    public let scrollMs: Int
    public let hitchMs: Int

    public init(screen: String, periodStart: Date, periodEnd: Date, scrollMs: Int, hitchMs: Int) {
        self.screen = screen
        self.periodStart = periodStart
        self.periodEnd = periodEnd
        self.scrollMs = scrollMs
        self.hitchMs = hitchMs
    }

    public var hitchRatioMsPerS: Double {
        guard scrollMs > 0 else { return 0 }
        let ratio = Double(hitchMs) * 1000 / Double(scrollMs)
        return min(1000, (ratio * 10).rounded() / 10)
    }
}

public struct FramePace: Sendable {
    public struct Frame: Equatable, Sendable {
        public let interval: Double
        public let promised: Double
    }

    private struct Tick: Sendable {
        let shown: Double
        let due: Double
    }

    private var previous: Tick?

    public init() {}

    public mutating func tick(shown: Double, due: Double) -> Frame? {
        defer { previous = Tick(shown: shown, due: due) }
        guard let previous else { return nil }
        return Frame(interval: shown - previous.shown, promised: previous.due - previous.shown)
    }
}

public struct ScrollHitchTally: Sendable {
    public static let lateFactor = 1.5
    public static let namedFromSeconds = 0.02
    static let namedAtMost = 100
    static let longestName = 128

    private struct Scrolling: Sendable {
        var start: Date
        var end: Date
        var seconds: Double
        var hitchSeconds: Double

        mutating func add(_ later: Scrolling) {
            end = later.end
            seconds += later.seconds
            hitchSeconds += later.hitchSeconds
        }

        func sample(_ screen: String) -> ScrollHitchSample? {
            let scrollMs = Int((seconds * 1000).rounded())
            guard scrollMs > 0 else { return nil }
            return ScrollHitchSample(
                screen: screen,
                periodStart: start,
                periodEnd: end,
                scrollMs: scrollMs,
                hitchMs: Int((hitchSeconds * 1000).rounded())
            )
        }
    }

    private var current: [String: Scrolling] = [:]
    private var smooth: [String: Scrolling] = [:]
    private var hitched: [ScrollHitchSample] = []
    private var order: [String] = []
    private var late: [ScrollHitchSample] = []

    public init() {}

    public var isEmpty: Bool { order.isEmpty }

    public mutating func frame(screen: String, interval: Double, expected: Double, work: MainWorkTotals = MainWorkTotals(), at date: Date) {
        guard interval > 0, expected > 0 else { return }
        if !order.contains(screen) { order.append(screen) }
        let frame = Scrolling(
            start: date.addingTimeInterval(-interval),
            end: date,
            seconds: interval,
            hitchSeconds: interval > expected * Self.lateFactor ? interval - expected : 0
        )
        if frame.hitchSeconds >= Self.namedFromSeconds, late.count < Self.namedAtMost, let sample = frame.sample(String("\(screen):late:\(work.label)".prefix(Self.longestName))) {
            late.append(sample)
        }
        if current[screen] == nil { current[screen] = frame } else { current[screen]?.add(frame) }
    }

    public mutating func stopped(_ screen: String) {
        guard let scroll = current.removeValue(forKey: screen) else { return }
        if scroll.hitchSeconds > 0 {
            if let sample = scroll.sample(screen) { hitched.append(sample) }
        } else if smooth[screen] == nil {
            smooth[screen] = scroll
        } else {
            smooth[screen]?.add(scroll)
        }
    }

    public mutating func drain() -> [ScrollHitchSample] {
        for screen in order { stopped(screen) }
        let samples = order.flatMap { screen in
            hitched.filter { $0.screen == screen } + [smooth[screen]?.sample(screen)].compactMap(\.self)
        } + late
        late = []
        smooth = [:]
        hitched = []
        order = []
        return samples
    }
}
