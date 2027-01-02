import Foundation

public struct EarWhileSpeaking: Sendable {
    public struct Limits: Sendable, Equatable {
        public var tailSeconds = 0.25
        public var sameSoundSeconds = PlayedSound.sameSoundSeconds
        public var playedArrivesWithin = 0.5
        public var heldBlocks = 26
        public var learningBlocks = 50
        public var leastVoice = -45.0
        public var leastShare = -15.0
        public var sternerEachMistake = 3.0
        public var sternest = 9.0
        public var voiceBlocks = 14
        public var voiceWithin = 20
        public var silentBlocks = 60

        public init() {}
    }

    public enum Step: Sendable, Equatable {
        case sound([Float])
        case someoneSpeaks
    }

    public struct Report: Sendable, Equatable {
        public internal(set) var blocks = 0
        public internal(set) var silent = 0
        public internal(set) var unmatched = 0
        public internal(set) var voices = 0
        public internal(set) var mistakes = 0
        var heardPower = 0.0
        var leftPower = 0.0

        public var heardDecibels: Double { EarWhileSpeaking.decibels(heardPower / Double(max(1, blocks))) }
        public var leftDecibels: Double { EarWhileSpeaking.decibels(leftPower / Double(max(1, blocks))) }

        public var told: String {
            let share = { (part: Int) in part * 100 / max(1, blocks) }
            let under = { (decibels: Double) in Int((-decibels).rounded()) }
            return "blocks-\(blocks)-silent-\(share(silent))-unmatched-\(share(unmatched))-under-\(under(heardDecibels))-left-\(under(leftDecibels))-voices-\(voices)-mistakes-\(mistakes)"
        }
    }

    private static let block = 2 * EchoRemover.hop

    private let limits: Limits
    private let rate = Double(EchoRemover.rate)
    private var remover: EchoRemover
    private var played = PlayedSound()
    private var waiting: [Float] = []
    private var waitingFrom: TimeInterval = 0
    private var coveredUntil = -TimeInterval.infinity
    private var held: [[Float]] = []
    private var voices: [Bool] = []
    private var open = false
    private var silentInARow = 0
    public private(set) var report = Report()

    public init(limits: Limits = Limits()) throws {
        remover = try EchoRemover()
        self.limits = limits
    }

    public var hears: Bool { silentInARow < limits.silentBlocks }

    public func covers(_ time: TimeInterval) -> Bool { time < coveredUntil }

    public mutating func played(_ samples: [Float], at time: TimeInterval) {
        played.add(samples, at: time)
    }

    public mutating func heard(_ samples: [Float], at time: TimeInterval, speaking: Bool) -> [Step] {
        guard !samples.isEmpty else { return [] }
        let end = time + Double(samples.count) / rate
        if speaking { coveredUntil = end + limits.tailSeconds }
        let goesOnFrom = waitingFrom + Double(waiting.count) / rate
        if abs(time - goesOnFrom) > limits.sameSoundSeconds { waitingFrom = time - Double(waiting.count) / rate }
        waiting += samples
        var steps: [Step] = []
        while waiting.count >= Self.block {
            guard waitingFrom < coveredUntil else {
                steps += uncovered()
                break
            }
            let alongside = played.sound(from: waitingFrom, count: Self.block)
            guard alongside != nil || end - waitingFrom > limits.playedArrivesWithin else { break }
            steps += covered(Array(waiting.prefix(Self.block)), alongside)
            waiting.removeFirst(Self.block)
            waitingFrom += Double(Self.block) / rate
        }
        return Self.joined(steps)
    }

    public mutating func wasMistaken() {
        report.mistakes += 1
        open = false
        voices = []
    }

    public mutating func finish() -> [Step] { uncovered() }

    private mutating func uncovered() -> [Step] {
        let last = held.flatMap { $0 } + waiting
        held = []
        waiting = []
        voices = []
        open = false
        return last.isEmpty ? [] : [.sound(last)]
    }

    private mutating func covered(_ heard: [Float], _ alongside: [Float]?) -> [Step] {
        let playing = alongside ?? [Float](repeating: 0, count: Self.block)
        let left = stride(from: 0, to: Self.block, by: EchoRemover.hop).flatMap { start in
            let part = start ..< start + EchoRemover.hop
            return remover.take(heard: Array(heard[part]), played: Array(playing[part]))
        }
        let heardPower = Self.power(heard)
        let leftPower = Self.power(left)
        note(heardPower, leftPower, matched: alongside != nil)
        let speaks = alongside != nil && isVoice(leftPower, of: heardPower)
        guard !open else { return [.sound(left)] }
        held.append(left)
        if speaks {
            open = true
            report.voices += 1
            defer { held = [] }
            return [.someoneSpeaks, .sound(held.flatMap { $0 })]
        }
        guard held.count > limits.heldBlocks else { return [] }
        held.removeFirst()
        return [.sound([Float](repeating: 0, count: Self.block))]
    }

    private mutating func note(_ heardPower: Double, _ leftPower: Double, matched: Bool) {
        report.blocks += 1
        report.heardPower += heardPower
        report.leftPower += leftPower
        if !matched { report.unmatched += 1 }
        if heardPower == 0 {
            report.silent += 1
            silentInARow += 1
        } else {
            silentInARow = 0
        }
    }

    private mutating func isVoice(_ leftPower: Double, of heardPower: Double) -> Bool {
        let sterner = min(limits.sternest, Double(report.mistakes) * limits.sternerEachMistake)
        let left = Self.decibels(leftPower)
        let stands = left > limits.leastVoice && left - Self.decibels(heardPower) > limits.leastShare + sterner
        voices = Array((voices + [stands]).suffix(limits.voiceWithin))
        return report.blocks > limits.learningBlocks && voices.count { $0 } >= limits.voiceBlocks
    }

    private static func joined(_ steps: [Step]) -> [Step] {
        steps.reduce(into: []) { joined, step in
            if case let .sound(more) = step, case let .sound(before)? = joined.last {
                joined[joined.count - 1] = .sound(before + more)
            } else {
                joined.append(step)
            }
        }
    }

    private static func power(_ samples: [Float]) -> Double {
        samples.reduce(0) { $0 + Double($1) * Double($1) } / Double(samples.count)
    }

    static func decibels(_ power: Double) -> Double { 10 * log10(max(power, 1e-12)) }
}
