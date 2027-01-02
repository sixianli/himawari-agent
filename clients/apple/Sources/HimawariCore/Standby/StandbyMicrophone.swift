import Foundation

public enum StandbyMicrophone: String, Codable, Sendable, Equatable {
    case headset
    case phone

    public struct Headset: Sendable, Equatable {
        public let keepsMusicGood: Bool

        public init(keepsMusicGood: Bool) {
            self.keepsMusicGood = keepsMusicGood
        }
    }

    public static func choose(headset: Headset?, playsMusic: Bool) -> StandbyMicrophone {
        guard let headset else { return .phone }
        return headset.keepsMusicGood || !playsMusic ? .headset : .phone
    }
}

public struct RecentSound: Sendable {
    public let rate: Double
    private let keepsSamples: Int
    private var samples: [Float] = []
    private var dropped = 0

    public init(rate: Double, keepsSeconds: TimeInterval) {
        self.rate = rate
        keepsSamples = max(1, Int(rate * keepsSeconds))
    }

    public var endsAt: TimeInterval { Double(dropped + samples.count) / rate }

    public mutating func hear(_ more: [Float]) {
        samples += more
        guard samples.count > 2 * keepsSamples else { return }
        let extra = samples.count - keepsSamples
        samples.removeFirst(extra)
        dropped += extra
    }

    public func since(_ seconds: TimeInterval) -> [Float] {
        let from = Int((seconds * rate).rounded()) - dropped
        return Array(samples.suffix(from: min(samples.count, max(0, samples.count - keepsSamples, from))))
    }

    public mutating func forget() {
        dropped += samples.count
        samples.removeAll()
    }
}
