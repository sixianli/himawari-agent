import Foundation

public struct VoicePlayback: Sendable, Equatable {
    public struct Ticket: Sendable, Equatable {
        fileprivate let round: Int
        fileprivate let reply: Int
        fileprivate let sound: Int
        public let silence: Int
    }

    public static let firstSilenceMs = 60
    public static let silenceAfterGapMs = 160

    private let framesPerSecond: Int
    private var round = 0
    private var reply = 0
    private var begunPlaying = false
    private var played = 0
    private var queued: [Int: Int] = [:]

    public init(framesPerSecond: Int) {
        self.framesPerSecond = framesPerSecond
    }

    public var isPlaying: Bool { !queued.isEmpty }

    public func isPlaying(reply: Int) -> Bool { queued[reply] != nil }

    public mutating func begin(reply: Int) {
        self.reply = reply
        begunPlaying = false
        played = 0
    }

    public mutating func queue(frames: Int) -> Ticket {
        let silenceMs = isPlaying ? 0 : begunPlaying ? Self.silenceAfterGapMs : Self.firstSilenceMs
        begunPlaying = true
        queued[reply, default: 0] += frames
        return Ticket(round: round, reply: reply, sound: frames, silence: silenceMs * framesPerSecond / 1000)
    }

    public mutating func finished(_ ticket: Ticket) {
        guard ticket.round == round, let left = queued[ticket.reply] else { return }
        queued[ticket.reply] = left > ticket.sound ? left - ticket.sound : nil
        if ticket.reply == reply { played += ticket.sound }
    }

    public mutating func stop() -> Int {
        round += 1
        queued = [:]
        return played * 1000 / framesPerSecond
    }
}
