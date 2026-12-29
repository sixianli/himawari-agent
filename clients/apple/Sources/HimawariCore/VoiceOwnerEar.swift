import Foundation

public struct VoiceIgnored: Sendable, Equatable {
    public let fromMs: Int
    public let toMs: Int
    public let text: String

    public init(fromMs: Int, toMs: Int, text: String) {
        self.fromMs = fromMs
        self.toMs = toMs
        self.text = text
    }

    var middleMs: Int { (fromMs + toMs) / 2 }
}

public final class VoiceOwnerEar: @unchecked Sendable {
    public typealias Likeness = @Sendable (_ samples: [Float]) async -> Float?

    private static let sameTalkMs = 1_500

    private let likeness: Likeness
    private let tell: @Sendable (VoiceCaptured) -> Void
    private let endWords: @Sendable (_ throughMs: Int) -> Void
    private let countOthers: @Sendable (Int) -> Void
    private let lock = NSLock()
    private var gate = VoiceOwnerGate()
    private var waiting: [VoiceHeard] = []
    private var saidPart: VoiceHeard?
    private var ignored: VoiceIgnored?
    private var others = 0
    private var holding = false
    private var known = false

    public init(
        likeness: @escaping Likeness,
        tell: @escaping @Sendable (VoiceCaptured) -> Void,
        endWords: @escaping @Sendable (_ throughMs: Int) -> Void,
        countOthers: @escaping @Sendable (Int) -> Void = { _ in }
    ) {
        self.likeness = likeness
        self.tell = tell
        self.endWords = endWords
        self.countOthers = countOthers
    }

    public func hear(_ sound: Data) {
        lock.withLock { follow(gate.take(VoicePCM.samples(sound))) }
    }

    public func heard(_ piece: VoiceHeard) {
        lock.withLock {
            if let last = waiting.last, !last.isFinal { waiting.removeLast() }
            waiting.append(piece)
            sortOut()
        }
    }

    public func finish() {
        lock.withLock { follow(gate.finish()) }
    }

    private func follow(_ steps: [VoiceOwnerGate.Step]) {
        for step in steps {
            switch step {
            case let .sound(samples):
                tell(.sound(VoicePCM.data(samples)))
            case .someoneSpeaks:
                break
            case let .ask(question):
                Task { [weak self, likeness] in
                    let score = await likeness(question.samples)
                    self?.answer(question.id, score)
                }
            case let .decided(speaker, fromMs):
                if speaker == .other { goOn() } else { holding = false }
                if known { endWords(fromMs) }
                known = true
                sortOut()
            case let .ended(speaker, _, toMs):
                if speaker == .other { endWords(toMs) }
                sortOut()
                holding = false
                known = false
            }
        }
    }

    private func answer(_ question: Int, _ score: Float?) {
        lock.withLock { follow(gate.judged(question, likeness: score)) }
    }

    private func sortOut() {
        while let piece = waiting.first {
            switch gate.speaker(fromMs: piece.fromMs, toMs: piece.toMs) {
            case .undecided:
                if !holding, !piece.text.isEmpty {
                    holding = true
                    tell(.holdOn)
                }
                return
            case .owner:
                saidPart = piece.isFinal || piece.text.isEmpty ? nil : piece
                tell(.heard(piece))
            case .other:
                ignore(piece)
            }
            waiting.removeFirst()
        }
    }

    private func ignore(_ piece: VoiceHeard) {
        if let part = saidPart {
            saidPart = nil
            tell(.heard(VoiceHeard(fromMs: part.fromMs, toMs: max(part.toMs, piece.toMs), text: "", isFinal: true)))
        }
        guard piece.isFinal, !piece.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let goesOn = ignored.flatMap { piece.fromMs - $0.toMs <= Self.sameTalkMs ? $0 : nil }
        if goesOn == nil {
            others += 1
            countOthers(others)
        }
        let whole = VoiceIgnored(fromMs: goesOn?.fromMs ?? piece.fromMs, toMs: piece.toMs, text: (goesOn?.text ?? "") + piece.text)
        ignored = whole
        tell(.ignored(whole))
    }

    private func goOn() {
        guard holding else { return }
        holding = false
        tell(.goOn)
    }
}
