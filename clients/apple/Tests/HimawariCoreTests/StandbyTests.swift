import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite("ADR 0444") struct StandbyPlanTests {
    private func waiting() -> StandbyPlan {
        var plan = StandbyPlan()
        _ = plan.take(.turnedOn)
        _ = plan.take(.opened)
        return plan
    }

    @Test func staysOffUntilTheOwnerTurnsItOn() {
        var plan = StandbyPlan()
        #expect(plan.take(.cameForward).isEmpty)
        #expect(plan.take(.power(lowPower: false, hot: false)).isEmpty)
        #expect(plan.take(.turnedOn) == [.open(after: 0)])
        #expect(!plan.hearsName)
        #expect(plan.take(.opened) == [.takeWarningBack])
        #expect(plan.hearsName)
    }

    @Test func goesBackToWaitingAfterACall() {
        var plan = waiting()
        _ = plan.take(.called)
        #expect(!plan.hearsName)
        #expect(plan.take(.callOver) == [.open(after: 0)])
        _ = plan.take(.opened)
        #expect(plan.hearsName)
    }

    @Test func triesAgainBeforeSayingThatItStopped() {
        var plan = StandbyPlan()
        _ = plan.take(.turnedOn)
        for seconds in StandbyPlan.triesAgainAfter {
            #expect(plan.take(.openingFailed(mayAsk: true)) == [.open(after: seconds)])
        }
        #expect(plan.take(.openingFailed(mayAsk: true)) == [.close, .takeWarningBack, .warn(.microphone)])
        #expect(plan.state == .halted(.microphone))
        #expect(plan.take(.cameForward) == [.open(after: 0)])
    }

    @Test func saysSoWhenItMayNotUseTheMicrophone() {
        var plan = StandbyPlan()
        _ = plan.take(.turnedOn)
        #expect(plan.take(.openingFailed(mayAsk: false)).contains(.warn(.notAllowed)))
    }

    @Test func plansTheWarningBeforeItCanBeSuspended() {
        var plan = waiting()
        #expect(plan.take(.interruptionBegan) == [.warnLater(.microphone, after: StandbyPlan.interruptionMayLast)])
        #expect(!plan.hearsName)
        #expect(plan.take(.interruptionEnded) == [.open(after: 0)])
        #expect(plan.take(.opened) == [.takeWarningBack])
    }

    @Test(arguments: [(true, false, StandbyTrouble.lowPower), (false, true, .hot), (true, true, .hot)])
    func stopsWhenThePhoneNeedsItAndComesBackByItself(lowPower: Bool, hot: Bool, trouble: StandbyTrouble) {
        var plan = waiting()
        #expect(plan.take(.power(lowPower: lowPower, hot: hot)) == [.close, .takeWarningBack, .warn(trouble)])
        #expect(plan.take(.power(lowPower: lowPower, hot: hot)).isEmpty)
        #expect(plan.take(.cameForward).isEmpty)
        #expect(plan.take(.power(lowPower: false, hot: false)) == [.open(after: 0)])
    }

    @Test func lowPowerNeverCutsACallShort() {
        var plan = waiting()
        _ = plan.take(.called)
        #expect(plan.take(.power(lowPower: true, hot: false)).isEmpty)
        #expect(plan.state == .talking)
        #expect(plan.take(.callOver).contains(.warn(.lowPower)))
    }

    @Test func turningItOffClosesTheMicrophoneWhateverItWasDoing() {
        for events in [[], [.called], [.interruptionBegan], [.power(lowPower: true, hot: false)]] as [[StandbyPlan.Event]] {
            var plan = waiting()
            for event in events { _ = plan.take(event) }
            #expect(plan.take(.turnedOff) == [.takeWarningBack, .close])
            #expect(plan.take(.interruptionEnded).isEmpty)
            #expect(!plan.isOn)
        }
    }
}

@Suite("ADR 0444") struct StandbySoundTests {
    @Test func neverMakesMusicWorse() {
        #expect(StandbyMicrophone.choose(headset: nil, playsMusic: false) == .phone)
        #expect(StandbyMicrophone.choose(headset: .init(keepsMusicGood: false), playsMusic: true) == .phone)
        #expect(StandbyMicrophone.choose(headset: .init(keepsMusicGood: false), playsMusic: false) == .headset)
        #expect(StandbyMicrophone.choose(headset: .init(keepsMusicGood: true), playsMusic: true) == .headset)
    }

    @Test func keepsOnlyTheLastSeconds() {
        var recent = RecentSound(rate: 100, keepsSeconds: 2)
        for second in 0 ..< 10 { recent.hear([Float](repeating: Float(second), count: 100)) }
        #expect(recent.endsAt == 10)
        #expect(recent.since(0).count == 200)
        #expect(recent.since(9) == [Float](repeating: 9, count: 100))
        #expect(recent.since(11).isEmpty)
        recent.forget()
        #expect(recent.since(0).isEmpty)
        #expect(recent.endsAt == 10)
    }

    @Test func dropsTheNameAndKeepsEveryWordAfterIt() {
        let words = TimedWords([
            .init("Himawari", start: 0.3, end: 1.0),
            .init("，", start: 1.0, end: 1.0),
            .init("明天", start: 0.9, end: 1.4),
            .init("几点开会", start: 1.4, end: 2.2),
        ])
        #expect(words.said(after: 1.05) == "明天几点开会")
        #expect(words.said(after: 0) == "Himawari，明天几点开会")
        #expect(TimedWords([.init("Himawari", start: 0.3, end: 1.0)]).said(after: 1.05).isEmpty)
        #expect(TimedWords([.init("没有时间", start: nil, end: nil)]).said(after: 1.05) == "没有时间")
    }

    @Test func sendsNothingFromBeforeTheWords() {
        let heard = Collected()
        let path = VoiceCapturePath(capture: { heard.add($0) }, silentFirst: 0.01)
        path.hear(VoicePCM.data([Float](repeating: 0.5, count: 100)))
        path.hear(VoicePCM.data([Float](repeating: 0.5, count: 100)))
        let sent = heard.sound
        #expect(sent.count == 200)
        #expect(sent.prefix(160).allSatisfy { $0 == 0 })
        #expect(sent.dropFirst(160).allSatisfy { $0 == 0.5 })
    }

    @Test func theTwoTonesAreShortAndDiffer() {
        #expect(VoicePCM.milliseconds(StandbyTone.heard) == 180)
        #expect(StandbyTone.heard != StandbyTone.resting)
        let samples = VoicePCM.samples(StandbyTone.heard)
        #expect(samples.max() ?? 0 < 0.2)
        #expect(abs(samples.last ?? 1) < 0.01)
    }

    private final class Collected: @unchecked Sendable {
        private let lock = NSLock()
        private var samples: [Float] = []
        var sound: [Float] { lock.withLock { samples } }
        func add(_ captured: VoiceCaptured) {
            if case let .sound(data) = captured { lock.withLock { samples += VoicePCM.samples(data) } }
        }
    }
}

@Suite("ADR 0444") struct StandbyRecordTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let exam = StandbyExam(call: 4, nearly: 1, pocketBelow: -20, woke: ["ears": 0.97, "pocket": 0.7, "table": 0.93])

    @Test func saysASceneIsNotReliableWhenItFailedTheExam() {
        #expect(StandbyRecord().reading(.pocket, exam: exam) == .notReliable)
        #expect(StandbyRecord().reading(.ears, exam: exam) == .notYet)
        #expect(StandbyRecord().reading(.table, exam: exam) == .notYet)
    }

    @Test func countsACallThatHadToBeRepeated() {
        var record = StandbyRecord()
        for index in 0 ..< StandbyRecord.enoughCalls - 1 { record.woke(.table, at: now.addingTimeInterval(Double(index) * 100)) }
        #expect(record.reading(.table, exam: exam) == .notYet)
        record.nearly(at: now)
        #expect(record.woke(.table, at: now.addingTimeInterval(3)) == 3)
        #expect(record.reading(.table, exam: exam) == .works(0.95))
        for _ in 0 ..< 3 {
            record.nearly(at: now)
            record.woke(.table, at: now.addingTimeInterval(2))
        }
        #expect(record.reading(.table, exam: exam) == .notReliable)
    }

    @Test func aNearMissLongAgoIsNotARepeat() {
        var record = StandbyRecord()
        record.nearly(at: now)
        #expect(record.woke(.ears, at: now.addingTimeInterval(StandbyRecord.repeatsWithin + 1)) == nil)
    }

    @Test func tellsPocketFromTableByHowMuffledItIs() {
        #expect(exam.scene(ears: true, muffled: -50) == .ears)
        #expect(exam.scene(ears: false, muffled: -25) == .pocket)
        #expect(exam.scene(ears: false, muffled: -5) == .table)
    }

    @Test func sendsOnlyNumbersAndForgetsWhatTheServerTook() async throws {
        var log = StandbyLog()
        var fact = StandbyFact(.woke, at: now)
        fact.confidence = 912
        fact.chimeMs = 210
        fact.mic = .phone
        fact.ears = false
        log.note(fact)
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 204, body: Data())])
        let http = DeviceHTTPClient(exchange: exchange, now: { now })
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        try await DeviceAPI(http: http).send(log.next)
        let request = try #require(exchange.requests.first)
        #expect(request.url?.path.hasSuffix("/standby/facts") == true)
        let body = try #require(request.httpBody)
        let sent = try #require(try JSONSerialization.jsonObject(with: body) as? [String: [[String: Any]]])
        let one = try #require(sent["facts"]?.first)
        #expect(Set(one.keys) == ["at", "what", "confidence", "chimeMs", "mic", "ears"])
        #expect(one["at"] as? String == "2027-01-15T08:00:00.000Z")
        log.sent(log.next)
        #expect(log.waiting.isEmpty)
    }

    @Test func showsTheCallOnTheSameCard() {
        #expect(StandbyLiveState(.off, call: nil, ears: false) == nil)
        #expect(StandbyLiveState(.waiting, call: nil, ears: true)?.phase == .waiting)
        #expect(StandbyLiveState(.talking, call: .thinking, ears: true)?.phase == .call(.thinking))
        #expect(StandbyLiveState(.interrupted, call: nil, ears: false)?.phase == .stopped(.microphone))
        #expect(StandbyLiveState(.halted(.hot), call: nil, ears: false)?.phase == .stopped(.hot))
    }
}
