import Foundation
@testable import HimawariCore
import Testing

private final class Sent: @unchecked Sendable {
    private let lock = NSLock()
    private var log: [VoiceCaptured] = []
    private var tallies: [VoiceLikenessTally] = []

    func add(_ captured: VoiceCaptured) { lock.withLock { log.append(captured) } }
    func add(_ tally: VoiceLikenessTally) { lock.withLock { tallies.append(tally) } }
    var all: [VoiceCaptured] { lock.withLock { log } }
    var last: VoiceLikenessTally? { lock.withLock { tallies.last } }
}

@Suite(.timeLimit(.minutes(2))) struct VoiceCapturePathTests {
    private let sent = Sent()

    private func sound(_ milliseconds: Int, _ level: Float) -> Data {
        VoicePCM.data((0 ..< milliseconds * 16).map { level * ($0 % 2 == 0 ? 1 : -1) })
    }

    private func until(_ met: () -> Bool) async {
        while !met() { try? await Task.sleep(for: .milliseconds(1)) }
    }

    @Test func wordsAVoiceprintTakesForSomeoneElsesStillGoOutAtOnceAndOnlyTheCountSaysSo() async {
        let path = VoiceCapturePath(capture: { [sent] in sent.add($0) }, likeness: { _ in 0.05 }, measured: { [sent] in sent.add($0) })
        #expect(sent.last?.told == "others-0-judged-0")
        let quiet = sound(1_000, 0)
        let speech = sound(1_100, 0.1)
        let piece = VoiceHeard(fromMs: 1_000, toMs: 2_000, text: "这是什么", isFinal: true)
        path.hear(quiet)
        path.hear(speech)
        path.take(.heard(piece))
        #expect(sent.all == [.sound(quiet), .sound(speech), .heard(piece)])
        await until { sent.last?.wouldWithhold == 1 }
        path.finish()
        #expect(sent.all == [.sound(quiet), .sound(speech), .heard(piece)])
        #expect(sent.last?.told == "others-1-judged-1-like-5-5")
    }

    @Test func withoutAVoiceprintNothingIsMeasured() {
        let path = VoiceCapturePath(capture: { [sent] in sent.add($0) }, measured: { [sent] in sent.add($0) })
        path.hear(sound(20, 0.1))
        path.take(.settled(throughMs: 20))
        #expect(sent.all == [.sound(sound(20, 0.1)), .settled(throughMs: 20)])
        #expect(sent.last == nil)
    }
}
