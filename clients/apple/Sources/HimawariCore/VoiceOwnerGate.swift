import Foundation

public struct VoiceOwnerGate: Sendable {
    public struct Limits: Sendable, Equatable {
        public var firstJudgement = 1.0
        public var judgementEvery = 0.5
        public var window = 2.0
        public var longWindow = 1.5
        public var otherWhenShort: Float = 0.24
        public var otherWhenLong: Float = 0.36
        public var surelyOwner: Float = 0.42
        public var ownerAgain: Float = 0.38
        public var othersInARow = 2
        public var onset = 0.06
        public var quiet = 0.5
        public var leastLevel: Float = 0.0025
        public var aboveNoise: Float = 2.5
        public var mostFirstNoise: Float = 0.01

        public init() {}
    }

    public enum Speaker: Sendable, Equatable {
        case undecided
        case owner
        case other
    }

    public struct Question: Sendable, Equatable {
        public let id: Int
        public let samples: [Float]
    }

    public enum Step: Sendable, Equatable {
        case sound([Float])
        case someoneSpeaks
        case ask(Question)
        case decided(Speaker, fromMs: Int)
        case ended(Speaker, fromMs: Int, toMs: Int)
    }

    private struct Span: Sendable {
        let from: Int
        var to: Int?
        var speaker: Speaker
    }

    private struct Asked: Sendable {
        let id: Int
        let block: Int
        let age: Int
        let seconds: Double
    }

    public static let sampleRate = 16_000
    private static let blockSamples = 320
    private static let blockMs = 20
    private static let quietestNoise: Float = 0.0001
    private static let spansKept = 60

    private let limits: Limits
    private var rest: [Float] = []
    private var block = 0
    private var noise: Float?
    private var loudBlocks = 0
    private var quietBlocks = 0
    private var speaking: Speaker?
    private var startedAt = 0
    private var held: [Float] = []
    private var window: [Float] = []
    private var lastAskedAge = 0
    private var asked: Asked?
    private var questions = 0
    private var othersInARow = 0
    private var firstOtherBlock = 0
    private var spans: [Span] = []

    public init(limits: Limits = Limits()) {
        self.limits = limits
    }

    public var hearsSomeone: Bool { speaking != nil }

    public mutating func take(_ samples: [Float]) -> [Step] {
        var steps: [Step] = []
        rest += samples
        var used = 0
        while rest.count - used >= Self.blockSamples {
            hear(Array(rest[used ..< used + Self.blockSamples]), into: &steps)
            used += Self.blockSamples
        }
        rest.removeFirst(used)
        return Self.joined(steps)
    }

    public mutating func judged(_ id: Int, likeness: Float?) -> [Step] {
        guard let answered = asked, answered.id == id, let speaker = speaking else { return [] }
        asked = nil
        guard let likeness else { return speaker == .owner ? [] : become(.owner) }
        let isOther = likeness < (answered.seconds >= limits.longWindow ? limits.otherWhenLong : limits.otherWhenShort)
        switch speaker {
        case .undecided:
            if isOther { return become(.other) }
            return likeness >= limits.surelyOwner || answered.age >= blocks(limits.window) ? become(.owner) : []
        case .owner:
            if othersInARow == 0 { firstOtherBlock = answered.block }
            othersInARow = isOther ? othersInARow + 1 : 0
            return othersInARow >= limits.othersInARow ? become(.other) : []
        case .other:
            return isOther || likeness < limits.ownerAgain ? [] : become(.owner)
        }
    }

    public mutating func finish() -> [Step] {
        var steps: [Step] = []
        if speaking != nil { end(into: &steps) } else { release(into: &steps) }
        if !rest.isEmpty { steps.append(.sound(rest)) }
        rest = []
        return Self.joined(steps)
    }

    public func speaker(fromMs: Int, toMs: Int) -> Speaker {
        var others = 0
        var owners = 0
        for span in spans {
            let end = span.to.map { $0 * Self.blockMs } ?? Int.max
            let shared = min(toMs, end) - max(fromMs, span.from * Self.blockMs)
            guard shared > 0 else { continue }
            switch span.speaker {
            case .undecided: return .undecided
            case .owner: owners += shared
            case .other: others += shared
            }
        }
        return others > 0 && others >= 2 * owners ? .other : .owner
    }

    private mutating func hear(_ sound: [Float], into steps: inout [Step]) {
        defer { block += 1 }
        let level = (sound.reduce(Float(0)) { $0 + $1 * $1 } / Float(sound.count)).squareRoot()
        let floor = noise ?? min(level, limits.mostFirstNoise)
        let isLoud = level >= max(limits.leastLevel, floor * limits.aboveNoise)
        if level > 0 { noise = min(max(floor, Self.quietestNoise) * (speaking == nil ? 1.005 : 1.001), max(level, Self.quietestNoise)) }
        loudBlocks = isLoud ? loudBlocks + 1 : 0
        quietBlocks = isLoud ? 0 : quietBlocks + 1
        guard let speaker = speaking else {
            wait(sound, isLoud: isLoud, into: &steps)
            return
        }
        window += sound
        let mostWindow = blocks(limits.window) * Self.blockSamples
        if window.count > mostWindow { window.removeFirst(window.count - mostWindow) }
        if speaker == .owner {
            steps.append(.sound(sound))
        } else {
            held += sound
            if speaker == .other { silence(held.count - window.count, into: &steps) }
        }
        if quietBlocks >= blocks(limits.quiet) {
            block += 1
            end(into: &steps)
            block -= 1
            return
        }
        ask(speaker, into: &steps)
    }

    private mutating func wait(_ sound: [Float], isLoud: Bool, into steps: inout [Step]) {
        guard isLoud else {
            release(into: &steps)
            window = []
            steps.append(.sound(sound))
            return
        }
        held += sound
        window += sound
        guard loudBlocks >= blocks(limits.onset) else { return }
        speaking = .undecided
        startedAt = block - loudBlocks + 1
        lastAskedAge = 0
        othersInARow = 0
        spans.append(Span(from: startedAt, to: nil, speaker: .undecided))
        if spans.count > Self.spansKept { spans.removeFirst() }
        steps.append(.someoneSpeaks)
    }

    private mutating func ask(_ speaker: Speaker, into steps: inout [Step]) {
        let age = block + 1 - startedAt
        guard asked == nil, age >= blocks(limits.firstJudgement), age - lastAskedAge >= blocks(limits.judgementEvery) else { return }
        lastAskedAge = age
        guard speaker != .owner || age >= blocks(limits.window) else { return }
        questions += 1
        asked = Asked(id: questions, block: block, age: age, seconds: Double(window.count) / Double(Self.sampleRate))
        steps.append(.ask(Question(id: questions, samples: window)))
    }

    private mutating func become(_ speaker: Speaker) -> [Step] {
        let was = speaking
        speaking = speaker
        othersInARow = 0
        var steps: [Step] = []
        var from = startedAt
        if was == .undecided {
            spans[spans.count - 1].speaker = speaker
        } else {
            let earliest = spans[spans.count - 1].from
            from = max(earliest, speaker == .other ? firstOtherBlock : block - held.count / Self.blockSamples)
            spans[spans.count - 1].to = from
            spans.append(Span(from: from, to: nil, speaker: speaker))
        }
        if speaker == .owner { release(into: &steps) }
        steps.append(.decided(speaker, fromMs: from * Self.blockMs))
        return Self.joined(steps)
    }

    private mutating func end(into steps: inout [Step]) {
        guard let speaker = speaking else { return }
        let last: Speaker = speaker == .other ? .other : .owner
        if last == .other { silence(held.count, into: &steps) } else { release(into: &steps) }
        spans[spans.count - 1].to = block
        spans[spans.count - 1].speaker = last
        steps.append(.ended(last, fromMs: spans[spans.count - 1].from * Self.blockMs, toMs: block * Self.blockMs))
        speaking = nil
        asked = nil
        window = []
        loudBlocks = 0
    }

    private mutating func release(into steps: inout [Step]) {
        if !held.isEmpty { steps.append(.sound(held)) }
        held = []
    }

    private mutating func silence(_ count: Int, into steps: inout [Step]) {
        guard count > 0 else { return }
        held.removeFirst(count)
        steps.append(.sound([Float](repeating: 0, count: count)))
    }

    private func blocks(_ seconds: Double) -> Int {
        Int((seconds * 1000).rounded()) / Self.blockMs
    }

    private static func joined(_ steps: [Step]) -> [Step] {
        var joined: [Step] = []
        for step in steps {
            if case let .sound(more) = step, case let .sound(before)? = joined.last {
                joined[joined.count - 1] = .sound(before + more)
            } else {
                joined.append(step)
            }
        }
        return joined
    }
}
