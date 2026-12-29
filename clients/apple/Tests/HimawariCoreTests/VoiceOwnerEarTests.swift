import Foundation
@testable import HimawariCore
import Testing

private final class Heard: @unchecked Sendable {
    private let lock = NSLock()
    private var log: [VoiceCaptured] = []
    private var ends: [Int] = []

    func add(_ captured: VoiceCaptured) { lock.withLock { log.append(captured) } }
    func end(_ throughMs: Int) { lock.withLock { ends.append(throughMs) } }
    var all: [VoiceCaptured] { lock.withLock { log } }
    var endings: [Int] { lock.withLock { ends } }
    var events: [VoiceCaptured] { all.filter { if case .sound = $0 { false } else { true } } }
    var sound: Data { all.reduce(into: Data()) { if case let .sound(more) = $1 { $0 += more } } }
}

@Suite(.timeLimit(.minutes(2))) struct VoiceOwnerEarTests {
    private let heard = Heard()

    private func ear(_ likeness: @escaping VoiceOwnerEar.Likeness) -> VoiceOwnerEar {
        VoiceOwnerEar(likeness: likeness, tell: { [heard] in heard.add($0) }, endWords: { [heard] in heard.end($0) })
    }

    private func sound(_ milliseconds: Int, _ level: Float) -> Data {
        VoicePCM.data((0 ..< milliseconds * 16).map { level * ($0 % 2 == 0 ? 1 : -1) })
    }

    private func words(_ text: String, _ from: Int, _ to: Int, final: Bool = true) -> VoiceHeard {
        VoiceHeard(fromMs: from, toMs: to, text: text, isFinal: final)
    }

    private func until(_ met: () -> Bool) async {
        while !met() { try? await Task.sleep(for: .milliseconds(1)) }
    }

    @Test func soundKeepsEveryBit() {
        let data = Data((0 ..< 4_000).flatMap { [UInt8(truncatingIfNeeded: $0 * 7), UInt8(truncatingIfNeeded: $0 * 13)] })
        #expect(VoicePCM.data(VoicePCM.samples(data)) == data)
    }

    @Test func wordsOfTheOwnerWaitForTheVoiceToBeKnownAndThenArriveWithTheSound() async {
        let ear = ear { _ in 0.6 }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(600, 0.1))
        ear.heard(words("帮我", 1_000, 1_500, final: false))
        #expect(heard.events == [.holdOn])
        #expect(heard.sound.count == 32_000)
        ear.hear(sound(600, 0.1))
        await until { heard.events.count == 2 }
        #expect(heard.events == [.holdOn, .heard(words("帮我", 1_000, 1_500, final: false))])
        #expect(heard.sound == sound(1_000, 0) + sound(1_200, 0.1))
    }

    @Test func wordsOfSomeoneElseAreNeverSentAndAreShownAsIgnored() async {
        let ear = ear { _ in 0.05 }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(1_100, 0.1))
        ear.heard(words("明天", 1_000, 1_800, final: false))
        await until { heard.events.contains(.goOn) }
        ear.heard(words("明天降温", 1_000, 2_000))
        ear.hear(sound(800, 0.1))
        ear.hear(sound(600, 0))
        ear.heard(words("，多穿点", 2_100, 2_800))
        #expect(heard.events == [
            .holdOn, .goOn,
            .ignored(VoiceIgnored(fromMs: 1_000, toMs: 2_000, text: "明天降温")),
            .ignored(VoiceIgnored(fromMs: 1_000, toMs: 2_800, text: "明天降温，多穿点")),
        ])
        #expect(heard.sound == sound(3_500, 0))
        #expect(heard.endings.last == 3_400)
    }

    @Test func aShortStopIsSentOnceTheOwnerFallsQuiet() {
        let ear = ear { _ in 0 }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(300, 0.1))
        ear.heard(words("停", 1_000, 1_300))
        ear.hear(sound(480, 0))
        #expect(heard.events == [.holdOn])
        ear.hear(sound(40, 0))
        #expect(heard.events == [.holdOn, .heard(words("停", 1_000, 1_300))])
        #expect(heard.sound == sound(1_000, 0) + sound(300, 0.1) + sound(520, 0))
    }

    @Test func whatWasShownOfAnOwnersSentenceIsTakenBackWhenTheRestIsSomeoneElses() async {
        let ear = ear { samples in abs(samples[samples.count - 1]) > 0.15 ? 0.05 : 0.6 }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(1_100, 0.1))
        ear.heard(words("嗯", 1_000, 1_400, final: false))
        await until { heard.events.count == 2 }
        for _ in 0 ..< 80 {
            ear.hear(sound(100, 0.2))
            for _ in 0 ..< 50 { await Task.yield() }
        }
        await until { heard.endings.count == 1 }
        ear.heard(words("嗯接下来是新闻", 1_000, 10_000))
        #expect(heard.events.suffix(2) == [
            .heard(words("", 1_000, 10_000)),
            .ignored(VoiceIgnored(fromMs: 1_000, toMs: 10_000, text: "嗯接下来是新闻")),
        ])
    }

    @Test func aModelThatCannotAnswerLeavesTheCallAsItWas() async {
        let ear = ear { _ in nil }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(1_200, 0.1))
        ear.heard(words("在吗", 1_000, 2_000))
        await until { heard.events.contains(.heard(words("在吗", 1_000, 2_000))) }
        #expect(heard.sound == sound(1_000, 0) + sound(1_200, 0.1))
    }

    @Test func hangingUpSendsWhatWasStillBeingHeld() {
        let ear = ear { _ in 0 }
        ear.hear(sound(1_000, 0))
        ear.hear(sound(400, 0.1))
        ear.heard(words("再见", 1_000, 1_400))
        ear.finish()
        #expect(heard.events == [.holdOn, .heard(words("再见", 1_000, 1_400))])
        #expect(heard.sound.count == 1_400 * 32)
    }
}
