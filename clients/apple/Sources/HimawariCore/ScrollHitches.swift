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

public struct ScrollHitchTally: Sendable {
    public static let lateFactor = 1.5

    private struct Screen: Sendable {
        var start: Date
        var end: Date
        var seconds: Double
        var hitchSeconds: Double
    }

    private var screens: [String: Screen] = [:]
    private var order: [String] = []

    public init() {}

    public var isEmpty: Bool { screens.isEmpty }

    public mutating func frame(screen: String, interval: Double, expected: Double, at date: Date) {
        guard interval > 0, expected > 0 else { return }
        var tally: Screen
        if let existing = screens[screen] {
            tally = existing
        } else {
            order.append(screen)
            tally = Screen(start: date.addingTimeInterval(-interval), end: date, seconds: 0, hitchSeconds: 0)
        }
        tally.seconds += interval
        if interval > expected * Self.lateFactor { tally.hitchSeconds += interval - expected }
        tally.end = date
        screens[screen] = tally
    }

    public mutating func drain() -> [ScrollHitchSample] {
        let samples = order.compactMap { name -> ScrollHitchSample? in
            guard let tally = screens[name] else { return nil }
            let scrollMs = Int((tally.seconds * 1000).rounded())
            guard scrollMs > 0 else { return nil }
            return ScrollHitchSample(
                screen: name,
                periodStart: tally.start,
                periodEnd: tally.end,
                scrollMs: scrollMs,
                hitchMs: Int((tally.hitchSeconds * 1000).rounded())
            )
        }
        screens = [:]
        order = []
        return samples
    }
}
