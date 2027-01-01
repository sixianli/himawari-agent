import Foundation

public struct VoiceLikenessTally: Sendable, Equatable {
    public internal(set) var wouldWithhold = 0
    public internal(set) var judged = 0
    public internal(set) var lowest: Float?
    public internal(set) var highest: Float?

    public init() {}

    public var told: String {
        let scores = [lowest, highest].compactMap { $0 }.map { String(max(0, Int(($0 * 100).rounded()))) }
        return (["others", String(wouldWithhold), "judged", String(judged)] + (scores.isEmpty ? [] : ["like"] + scores)).joined(separator: "-")
    }

    mutating func judge(_ likeness: Float) {
        judged += 1
        lowest = min(lowest ?? likeness, likeness)
        highest = max(highest ?? likeness, likeness)
    }
}

public final class VoiceCapturePath: @unchecked Sendable {
    private let capture: @Sendable (VoiceCaptured) -> Void
    private let measured: @Sendable (VoiceLikenessTally) -> Void
    private let lock = NSLock()
    private var tally = VoiceLikenessTally()
    private var measuring: VoiceOwnerEar?

    public init(
        capture: @escaping @Sendable (VoiceCaptured) -> Void,
        likeness: VoiceOwnerEar.Likeness? = nil,
        measured: @escaping @Sendable (VoiceLikenessTally) -> Void = { _ in }
    ) {
        self.capture = capture
        self.measured = measured
        guard let likeness else { return }
        measuring = VoiceOwnerEar(
            likeness: { [weak self] samples in
                let score = await likeness(samples)
                if let score { self?.count { $0.judge(score) } }
                return score
            },
            tell: { _ in },
            countOthers: { [weak self] others in self?.count { $0.wouldWithhold = others } }
        )
        measured(tally)
    }

    public func hear(_ sound: Data) {
        capture(.sound(sound))
        measuring?.hear(sound)
    }

    public func take(_ captured: VoiceCaptured) {
        capture(captured)
        if case let .heard(piece) = captured { measuring?.heard(piece) }
    }

    public func finish() {
        measuring?.finish()
    }

    private func count(_ edit: (inout VoiceLikenessTally) -> Void) {
        lock.withLock {
            edit(&tally)
            measured(tally)
        }
    }
}
