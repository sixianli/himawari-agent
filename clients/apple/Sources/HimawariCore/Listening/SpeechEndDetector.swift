import Foundation

public struct SpeechEndDetector: Sendable, Equatable {
    public struct Segment: Sendable, Equatable {
        public let start: TimeInterval
        public let end: TimeInterval
        public var duration: TimeInterval { end - start }
    }

    public static let trailingSilence: TimeInterval = 0.7
    public static let minimumSpeech: TimeInterval = 0.4
    public static let leadingPadding: TimeInterval = 0.2
    public static let longestSegment: TimeInterval = 10
    public static let absoluteFloor: Double = -45
    public static let marginAboveNoise: Double = 12

    private var clock: TimeInterval = 0
    private var noiseFloor: Double = -60
    private var speechStart: TimeInterval?
    private var lastLoud: TimeInterval = 0

    public init(startingAt time: TimeInterval = 0) {
        clock = time
        lastLoud = time
    }

    public mutating func feed(level: Double, duration: TimeInterval) -> Segment? {
        let bufferEnd = clock + duration
        defer { clock = bufferEnd }
        let threshold = max(Self.absoluteFloor, noiseFloor + Self.marginAboveNoise)
        let loud = level > threshold
        if !loud {
            noiseFloor = level < noiseFloor ? level : noiseFloor + (level - noiseFloor) * 0.02
        }
        if loud {
            noiseFloor += (level - noiseFloor) * 0.005
            if speechStart == nil { speechStart = max(0, clock - Self.leadingPadding) }
            lastLoud = bufferEnd
            if let start = speechStart, bufferEnd - start >= Self.longestSegment {
                speechStart = nil
                return Segment(start: start, end: bufferEnd)
            }
            return nil
        }
        guard let start = speechStart, bufferEnd - lastLoud >= Self.trailingSilence else { return nil }
        speechStart = nil
        let segment = Segment(start: start, end: lastLoud + 0.1)
        return segment.duration - Self.leadingPadding >= Self.minimumSpeech ? segment : nil
    }
}
