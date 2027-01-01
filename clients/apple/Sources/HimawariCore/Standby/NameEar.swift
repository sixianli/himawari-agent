import Foundation

public struct NameHeard: Sendable, Equatable {
    public let isCall: Bool
    public let confidence: Double
    public let endsAt: TimeInterval
    public let muffled: Int
}

public struct NameEar: Sendable {
    public struct Bars: Sendable, Equatable {
        public let call: Float
        public let nearly: Float

        public init(call: Float, nearly: Float) {
            self.call = call
            self.nearly = nearly
        }
    }

    static let secondsPerFrame = Double(NameFeatures.hop) / Double(NameFeatures.sampleRate)
    static let settlesAfterFrames = 60
    static let restsAfterCallFrames = 150
    static let firesAfterName: TimeInterval = 0.12
    static let heardInName = 90
    static let highBandsFrom = 27

    private let net: NameNet
    private let bars: Bars
    private var features = NameFeatures()
    private var gate = SoundGate()
    private var listening: NameListening?
    private var recent: [NameFeatures.Frame] = []
    private var frames = 0
    private var resting = 0
    private var best: (score: Float, frame: Int)?

    public private(set) var judgedFrames = 0

    public init(net: NameNet, bars: Bars) {
        self.net = net
        self.bars = bars
    }

    public var heardSeconds: TimeInterval { Double(frames) * Self.secondsPerFrame }
    public var judgedSeconds: TimeInterval { Double(judgedFrames) * Self.secondsPerFrame }

    public mutating func hear(_ samples: [Float]) -> [NameHeard] {
        features.hear(samples).compactMap { hear($0) }
    }

    private mutating func hear(_ frame: NameFeatures.Frame) -> NameHeard? {
        frames += 1
        recent.append(frame)
        if recent.count > net.remembersFrames { recent.removeFirst() }
        gate.hear(frame.energy)
        guard gate.isOpen else {
            listening = nil
            return settle(now: true)
        }
        let score: Float?
        if listening == nil {
            var fresh = NameListening(net)
            score = recent.reduce(nil) { fresh.hear($1.values) ?? $0 }
            listening = fresh
            judgedFrames += recent.count
        } else {
            score = listening?.hear(frame.values)
            judgedFrames += 1
        }
        if resting > 0 {
            resting -= 1
            return nil
        }
        if let score, score >= bars.call {
            resting = Self.restsAfterCallFrames
            best = nil
            return heard(score, at: frames, isCall: true)
        }
        if let score, score >= bars.nearly, score > best?.score ?? -.infinity {
            best = (score, frames)
        }
        return settle(now: false)
    }

    private mutating func settle(now: Bool) -> NameHeard? {
        guard let best, now || frames - best.frame >= Self.settlesAfterFrames else { return nil }
        self.best = nil
        return heard(best.score, at: best.frame, isCall: false)
    }

    private func heard(_ score: Float, at frame: Int, isCall: Bool) -> NameHeard {
        let name = recent.suffix(Self.heardInName)
        let high = name.reduce(Float(0)) { $0 + $1.energy[Self.highBandsFrom...].reduce(0, +) }
        let low = name.reduce(Float(0)) { $0 + $1.energy[..<Self.highBandsFrom].reduce(0, +) }
        let ratio = 10 * log10(Double(max(high, .leastNormalMagnitude) / max(low, .leastNormalMagnitude)))
        return NameHeard(
            isCall: isCall,
            confidence: 1 / (1 + exp(-Double(score))),
            endsAt: Double(frame) * Self.secondsPerFrame - Self.firesAfterName,
            muffled: Int(max(-100, min(100, ratio)).rounded())
        )
    }
}
