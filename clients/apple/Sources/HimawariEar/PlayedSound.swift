import Foundation

public struct PlayedSound: Sendable {
    private static let keptSeconds = 3.0
    private static let sameSoundSeconds = 0.01

    private let rate: Double
    private var samples: [Float] = []
    private var startsAt: TimeInterval = 0

    public init(rate: Int = EchoRemover.rate) {
        self.rate = Double(rate)
    }

    private var endsAt: TimeInterval { startsAt + Double(samples.count) / rate }

    public mutating func add(_ played: [Float], at time: TimeInterval) {
        guard !played.isEmpty else { return }
        let gap = time - endsAt
        if samples.isEmpty || gap > Self.keptSeconds || gap < -Self.keptSeconds {
            samples = []
            startsAt = time
        } else if gap > Self.sameSoundSeconds {
            samples += [Float](repeating: 0, count: Int((gap * rate).rounded()))
        } else if gap < -Self.sameSoundSeconds {
            samples.removeLast(min(samples.count, Int((-gap * rate).rounded())))
        }
        samples += played
        let extra = samples.count - Int(Self.keptSeconds * rate)
        guard extra > 0 else { return }
        samples.removeFirst(extra)
        startsAt += Double(extra) / rate
    }

    public func sound(from time: TimeInterval, count: Int) -> [Float]? {
        let first = Int(((time - startsAt) * rate).rounded())
        guard !samples.isEmpty, first >= 0, first + count <= samples.count else { return nil }
        return Array(samples[first ..< first + count])
    }
}
