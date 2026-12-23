import Foundation

public struct VoiceCallWords: Sendable, Equatable {
    public var startsAtMs = 0
    private var waiting: VoiceHeard?
    private var settledToMs = 0

    public init() {}

    public mutating func heard(_ text: String, isFinal: Bool, from start: TimeInterval, to end: TimeInterval) -> VoiceHeard? {
        let piece = VoiceHeard(fromMs: startsAtMs + Self.ms(start), toMs: startsAtMs + Self.ms(end), text: text, isFinal: isFinal)
        guard piece.toMs > settledToMs, waiting != nil || !text.isEmpty else { return nil }
        if isFinal {
            if let waiting, piece.toMs > waiting.fromMs { self.waiting = nil }
        } else {
            waiting = piece
        }
        return piece
    }

    public func unsettled(throughMs: Int) -> Bool {
        waiting.map { $0.middleMs <= throughMs } ?? false
    }

    public mutating func settle(throughMs: Int) -> VoiceHeard? {
        guard let waiting, waiting.middleMs <= throughMs else { return nil }
        self.waiting = nil
        settledToMs = waiting.toMs
        return VoiceHeard(fromMs: waiting.fromMs, toMs: waiting.toMs, text: waiting.text, isFinal: true)
    }

    private static func ms(_ seconds: TimeInterval) -> Int {
        seconds.isFinite ? Int((seconds * 1000).rounded()) : 0
    }
}
