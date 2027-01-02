import Foundation
import Testing
@testable import HimawariCore

private struct Hung: Error {}

private final class Happenings: @unchecked Sendable {
    private let lock = NSLock()
    private var listeners: [UUID: AsyncStream<Void>.Continuation] = [:]

    func happened() {
        for listener in lock.withLock({ Array(listeners.values) }) { listener.yield() }
    }

    func until(_ met: @Sendable () async -> Bool) async throws {
        let id = UUID()
        let (news, listener) = AsyncStream.makeStream(of: Void.self, bufferingPolicy: .bufferingNewest(1))
        lock.withLock { listeners[id] = listener }
        defer { lock.withLock { listeners[id] = nil } }
        listener.yield()
        for await _ in news where await met() { return }
        throw CancellationError()
    }
}

private let happenings = Happenings()

private final class TapeChannel: VoiceCallChannel, @unchecked Sendable {
    enum Sent: Equatable {
        case frame(VoiceCallFrame)
        case sound(Int)
    }

    let callId: String
    private let lock = NSLock()
    private var log: [Sent] = []
    private var shut = false
    private let arrivals: AsyncThrowingStream<VoiceCallNews, Error>
    private let arrive: AsyncThrowingStream<VoiceCallNews, Error>.Continuation
    private let blocksSending: Bool

    init(callId: String, blocksSending: Bool = false) {
        self.callId = callId
        self.blocksSending = blocksSending
        (arrivals, arrive) = AsyncThrowingStream.makeStream(of: VoiceCallNews.self)
    }

    var sent: [Sent] { lock.withLock { log } }
    var frames: [VoiceCallFrame] { sent.compactMap { if case let .frame(frame) = $0 { frame } else { nil } } }
    var closed: Bool { lock.withLock { shut } }

    func tell(_ json: String) {
        if let news = VoiceCallNews.decode(Data(json.utf8)) { arrive.yield(news) }
    }

    func drop() { arrive.finish(throwing: Hung()) }

    func send(_ frame: VoiceCallFrame) async throws {
        try await wait()
        lock.withLock { log.append(.frame(frame)) }
        happenings.happened()
    }

    func send(sound: Data) async throws {
        try await wait()
        lock.withLock { log.append(.sound(sound.count)) }
        happenings.happened()
    }

    private func wait() async throws {
        if blocksSending { try await until { self.closed } }
        if closed { throw Hung() }
    }

    func receive() async throws -> VoiceCallNews? {
        for try await arrival in arrivals { return arrival }
        return nil
    }

    func close() {
        lock.withLock { shut = true }
        arrive.finish()
        happenings.happened()
    }
}

private final class CountingSpeaker: VoiceCallSpeaker, @unchecked Sendable {
    private let lock = NSLock()
    private var bytes = 0
    private var stops = 0
    private var paused = false

    func pause() {
        lock.withLock { paused = true }
        happenings.happened()
    }

    func resume() {
        lock.withLock { paused = false }
        happenings.happened()
    }

    var isPaused: Bool { lock.withLock { paused } }

    func begin(reply: Int) { lock.withLock { bytes = 0 } }
    func play(_ sound: Data) {
        lock.withLock { bytes += sound.count }
        happenings.happened()
    }

    func stop() -> Int { lock.withLock { stops += 1; return bytes / 96 } }
    func finishPlaying(reply: Int) async {}
    var playedMs: Int { lock.withLock { bytes / 96 } }
    var stopped: Int { lock.withLock { stops } }
}

private actor Exchange {
    private(set) var channels: [TapeChannel] = []
    private var plan: [Result<Bool, Error>]

    init(_ plan: [Result<Bool, Error>] = []) { self.plan = plan }

    func dial(_ callId: String) throws -> VoiceCallChannel {
        let next = plan.isEmpty ? .success(false) : plan.removeFirst()
        let channel = TapeChannel(callId: callId, blocksSending: try next.get())
        channels.append(channel)
        happenings.happened()
        return channel
    }

    func channel(_ index: Int) async throws -> TapeChannel {
        try await until { await self.channels.count > index }
        return channels[index]
    }
}

private func until(_ met: @Sendable () async -> Bool) async throws {
    try await happenings.until(met)
}

private final class WrittenVoice: VoiceSpeech, @unchecked Sendable {
    private let lock = NSLock()
    private var said: [String] = []
    private let holds: Bool

    init(holds: Bool = false) { self.holds = holds }

    var sentences: [String] { lock.withLock { said } }

    func sound(saying sentence: String) -> AsyncStream<Data> {
        lock.withLock { said.append(sentence) }
        let (sounds, arrive) = AsyncStream.makeStream(of: Data.self)
        arrive.yield(Data(count: 96 * 100))
        if !holds { arrive.finish() }
        return sounds
    }
}

private actor Updates {
    private(set) var all: [VoiceCallUpdate] = []
    func add(_ update: VoiceCallUpdate) {
        all.append(update)
        happenings.happened()
    }
}

private final class MinuteHand: @unchecked Sendable {
    private let lock = NSLock()
    private var minutes = 0

    func nextMinute() -> Date {
        lock.withLock {
            minutes += 1
            return Date(timeIntervalSince1970: TimeInterval(minutes * 60))
        }
    }
}

private actor Door {
    private var isOpen = false
    private var waiting: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        guard !isOpen else { return }
        await withCheckedContinuation { waiting.append($0) }
    }

    func open() {
        isOpen = true
        for guest in waiting { guest.resume() }
        waiting = []
    }
}

private final class HeldClock: @unchecked Sendable {
    private let lock = NSLock()
    private var time = Date(timeIntervalSince1970: 1_800_000_000)

    var now: Date { lock.withLock { time } }

    func pass(_ seconds: TimeInterval) async {
        lock.withLock { time += seconds }
        try? await Task.sleep(for: .milliseconds(4))
    }

    func wait(_ seconds: TimeInterval) async {
        let until = now + seconds
        while now < until, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(1)) }
    }
}

private struct Rig {
    let exchange: Exchange
    let speaker = CountingSpeaker()
    let voice: WrittenVoice
    let line: VoiceCallLine
    let updates = Updates()
    let settles: AsyncStream<Int>

    init(
        _ plan: [Result<Bool, Error>] = [],
        voice: WrittenVoice = WrittenVoice(),
        now: @escaping @Sendable () -> Date = { Date() },
        pause: @escaping @Sendable (TimeInterval) async -> Void = { _ in await Task.yield() }
    ) {
        let exchange = Exchange(plan)
        self.exchange = exchange
        self.voice = voice
        let (settles, settle) = AsyncStream.makeStream(of: Int.self)
        self.settles = settles
        let line = VoiceCallLine(connect: { try await exchange.dial($0) }, speaker: speaker, speech: voice, settle: { settle.yield($0) }, now: now, pause: pause)
        self.line = line
        let updates = updates
        Task { for await update in line.updates { await updates.add(update) } }
        Task { await line.run() }
    }
}

@Suite(.timeLimit(.minutes(5))) struct VoiceCallLineTests {
    private let second = Data(count: 32_000)

    @Test func soundAndWordsReachTheServerInTheOrderTheyWereCaptured() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        let words = VoiceHeard(fromMs: 0, toMs: 900, text: "你好", isFinal: true)
        await rig.line.take(.sound(second))
        await rig.line.take(.heard(words))
        await rig.line.take(.settled(throughMs: 1000))
        try await until { channel.sent.count == 4 }
        #expect(channel.sent == [.frame(.mic(atMs: 0)), .sound(32_000), .frame(.heard(words)), .frame(.settled(throughMs: 1000))])
    }

    @Test func whatWasSaidBeforeTheCallConnectedReachesTheServerFirst() async throws {
        let connects = Door()
        let rig = Rig([.failure(URLError(.notConnectedToInternet))], pause: { _ in await connects.wait() })
        try await until { await rig.updates.all.contains(.reconnecting) }
        await rig.line.take(.called(.ears))
        await rig.line.take(.sound(second))
        await rig.line.take(.sound(Data(count: 16_000)))
        await connects.open()
        let channel = try await rig.exchange.channel(0)
        await rig.line.take(.sound(Data(count: 3_200)))
        try await until { channel.sent.count == 5 }
        #expect(channel.sent == [.frame(.mic(atMs: 0)), .frame(.called(.ears)), .sound(32_000), .sound(16_000), .sound(3_200)])
    }

    @Test func aLongWaitForTheCallKeepsTheLatestHalfMinute() async throws {
        let connects = Door()
        let rig = Rig([.failure(URLError(.notConnectedToInternet))], pause: { _ in await connects.wait() })
        try await until { await rig.updates.all.contains(.reconnecting) }
        for _ in 0 ..< 40 { await rig.line.take(.sound(second)) }
        await connects.open()
        let channel = try await rig.exchange.channel(0)
        try await until { channel.sent.count == 31 }
        #expect(channel.sent.first == .frame(.mic(atMs: 10_000)))
    }

    @Test func aReplyIsReadSentenceBySentenceAndReportedWhenItHasBeenHeard() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"好，我查一下。你是从"}"#)
        try await until { rig.voice.sentences == ["好，我查一下。"] }
        channel.tell(#"{"type":"saying","reply":1,"text":"家走吗"}"#)
        #expect(channel.frames.allSatisfy { if case .played = $0 { false } else { true } })
        channel.tell(#"{"type":"said","reply":1}"#)
        try await until { channel.frames.contains(.played(reply: 1, playedMs: 200)) }
        #expect(rig.voice.sentences == ["好，我查一下。", "你是从家走吗"])
        #expect(await rig.updates.all.contains(.saying(reply: 1, text: "家走吗")))
    }

    @Test func anAnswerReadAloudIsNotWrittenUnderTheMessageAgain() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"speaking","reply":3,"readsMessageId":"m9"}"#)
        channel.tell(#"{"type":"saying","reply":3,"text":"提醒设好了。"}"#)
        channel.tell(#"{"type":"said","reply":3}"#)
        try await until { channel.frames.contains(.played(reply: 3, playedMs: 100)) }
        #expect(await rig.updates.all.allSatisfy { if case .saying = $0 { false } else { true } })
    }

    @Test func cuttingInStopsItAndNothingMoreOfThatReplyIsSaid() async throws {
        let rig = Rig(voice: WrittenVoice(holds: true))
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"坐九点半的新干线。八点五十出门。"}"#)
        try await until { rig.speaker.playedMs == 100 }
        channel.tell(#"{"type":"stop","reply":1}"#)
        try await until { channel.frames.contains(.stopped(reply: 1, playedMs: 100)) }
        channel.tell(#"{"type":"saying","reply":1,"text":"路上小心。"}"#)
        channel.tell(#"{"type":"said","reply":1}"#)
        channel.tell(#"{"type":"speaking","reply":2,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":2,"text":"好，你说。"}"#)
        try await until { rig.voice.sentences.contains("好，你说。") }
        #expect(rig.voice.sentences == ["坐九点半的新干线。", "好，你说。"])
        #expect(channel.frames.allSatisfy { if case .played = $0 { false } else { true } })
    }

    @Test func speechStopsForAVoiceNotYetKnownAndGoesOnWhenItIsNotTheOwners() async throws {
        let rig = Rig(voice: WrittenVoice(holds: true), pause: { _ in try? await Task.sleep(for: .seconds(600)) })
        let channel = try await rig.exchange.channel(0)
        await rig.line.take(.holdOn)
        #expect(!rig.speaker.isPaused)
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"大阪周六多云。"}"#)
        try await until { rig.speaker.playedMs == 100 }
        await rig.line.take(.holdOn)
        #expect(rig.speaker.isPaused)
        await rig.line.take(.goOn)
        #expect(!rig.speaker.isPaused)
        let words = VoiceIgnored(fromMs: 100, toMs: 900, text: "明天降温")
        await rig.line.take(.ignored(words))
        try await until { await rig.updates.all.contains(.ignored(words)) }
        #expect(rig.speaker.stopped == 0)
        #expect(channel.frames.allSatisfy { if case .heard = $0 { false } else { true } })
    }

    @Test func speechGoesOnByItselfWhenTheServerDoesNotStopIt() async throws {
        let (waits, wait) = AsyncStream.makeStream(of: TimeInterval.self)
        let rig = Rig(voice: WrittenVoice(holds: true), pause: { seconds in wait.yield(seconds) })
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"大阪周六多云。"}"#)
        try await until { rig.speaker.playedMs == 100 }
        await rig.line.take(.holdOn)
        for await seconds in waits {
            #expect(seconds == VoiceCallPatience().holdSeconds)
            break
        }
        try await until { !rig.speaker.isPaused }
    }

    @Test func speechStaysHeldForAsLongAsSomeoneSpeaksEvenBeforeAnyWordIsWritten() async throws {
        let clock = HeldClock()
        let rig = Rig(voice: WrittenVoice(holds: true), now: { clock.now }, pause: { await clock.wait($0) })
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"大阪周六多云。"}"#)
        try await until { rig.speaker.playedMs == 100 }
        let quiet = VoicePCM.data([Float](repeating: 0.0005, count: 1_600))
        let voice = VoicePCM.data((0 ..< 1_600).map { 0.1 * sin(Float($0) * 0.2) })
        for _ in 0 ..< 5 { await rig.line.take(.sound(quiet)) }
        await rig.line.take(.holdOn)
        for _ in 0 ..< 40 {
            await rig.line.take(.sound(voice))
            await clock.pass(0.1)
        }
        #expect(rig.speaker.isPaused)
        for _ in 0 ..< 30 {
            await rig.line.take(.sound(quiet))
            await clock.pass(0.1)
        }
        try await until { !rig.speaker.isPaused }
        await rig.line.take(.holdOn)
        for _ in 0 ..< 130 {
            await rig.line.take(.sound(voice))
            await clock.pass(0.1)
        }
        try await until { !rig.speaker.isPaused }
    }

    @Test func howOftenIgnoredWordsWereClaimedIsToldWithTheCondition() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        await rig.line.take(.condition(VoiceGearCondition(microphone: "direct-48000-1-heard-1", words: "ready-others-2")))
        await rig.line.claimed()
        try await until { channel.frames.contains(.condition(VoiceGearCondition(microphone: "direct-48000-1-heard-1", words: "ready-others-2-claimed-1"))) }
    }

    @Test func whatTheServerHeardForThePhoneIsShownOnceEvenIfThePhoneWritesItDownLater() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        channel.tell(#"{"type":"heard","from":100,"to":1100,"text":"听得见吗","final":true}"#)
        let shown = VoiceHeard(fromMs: 100, toMs: 1100, text: "听得见吗", isFinal: true)
        try await until { await rig.updates.all.contains(.heard(shown)) }
        let late = VoiceHeard(fromMs: 150, toMs: 1000, text: "听得见嘛", isFinal: true)
        let next = VoiceHeard(fromMs: 2000, toMs: 2600, text: "你好", isFinal: true)
        await rig.line.take(.heard(late))
        await rig.line.take(.heard(next))
        try await until { await rig.updates.all.contains(.heard(next)) }
        #expect(await !rig.updates.all.contains(.heard(late)))
        try await until { channel.frames.contains(.heard(late)) }
    }

    @Test func thePhoneTellsTheServerHowItsMicrophoneAndDictationAreDoingAndSaysItAgainAfterALostConnection() async throws {
        let rig = Rig()
        let condition = VoiceGearCondition(microphone: "direct-48000-1-heard-1", words: "ready")
        let first = try await rig.exchange.channel(0)
        await rig.line.take(.condition(condition))
        try await until { first.frames.contains(.condition(condition)) }
        #expect(try VoiceCallFrame.condition(condition).encoded() == #"{"microphone":"direct-48000-1-heard-1","type":"condition","words":"ready"}"#)
        first.drop()
        let second = try await rig.exchange.channel(1)
        try await until { second.frames.contains(.condition(condition)) }
    }

    @Test func aCallStartedByTheNameSaysWhoWasHeardAndSaysItAgainAfterALostConnection() async throws {
        let rig = Rig()
        let first = try await rig.exchange.channel(0)
        await rig.line.take(.called(.ears))
        await rig.line.take(.called(.ears))
        try await until { first.frames.contains(.called(.ears)) }
        #expect(first.frames.filter { $0 == .called(.ears) }.count == 1)
        #expect(try VoiceCallFrame.called(.maybeOwner).encoded() == #"{"heard":"maybe_owner","type":"called"}"#)
        first.drop()
        let second = try await rig.exchange.channel(1)
        try await until { second.frames.contains(.called(.ears)) }
    }

    @Test func aCallStartedByHandSaysNothingAboutAName() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        await rig.line.take(.sound(second))
        try await until { channel.sent.contains(.sound(32_000)) }
        #expect(channel.frames.allSatisfy { if case .called = $0 { false } else { true } })
    }

    @Test func takingTheHeadphonesOffStopsWhatIsBeingReadSoTheRoomDoesNotHearIt() async throws {
        let rig = Rig(voice: WrittenVoice(holds: true))
        let channel = try await rig.exchange.channel(0)
        await rig.line.take(.called(.ears))
        channel.tell(#"{"type":"speaking","reply":1,"readsMessageId":null}"#)
        channel.tell(#"{"type":"saying","reply":1,"text":"体检报告里血压偏高。"}"#)
        try await until { rig.speaker.playedMs == 100 }
        await rig.line.take(.called(.owner))
        try await until { channel.frames.contains(.played(reply: 1, playedMs: 100)) }
        #expect(rig.speaker.stopped == 1)
        #expect(channel.frames.contains(.called(.owner)))
    }

    @Test func theServersOneStateIsReadWithWhatIsBeingDone() {
        let read = { (json: String) in VoiceCallNews.decode(Data(json.utf8)) }
        #expect(read(#"{"type":"state","state":"live","now":"thinking"}"#) == .state(live: true, now: .thinking))
        #expect(read(#"{"type":"state","state":"live","now":"working","about":"看你明天的日程"}"#) == .state(live: true, now: .working("看你明天的日程")))
        #expect(read(#"{"type":"state","state":"live","now":"asking","about":"发一封邮件"}"#) == .state(live: true, now: .asking))
        #expect(read(#"{"type":"state","state":"connecting","now":"listening"}"#) == .state(live: false, now: .listening))
        #expect(read(#"{"type":"state","state":"live","sees":true,"now":"listening"}"#) == .state(live: true, now: .listening, sees: true))
        #expect(read(#"{"type":"view","state":"close"}"#) == .stopShowing)
        #expect(read(#"{"type":"view","state":"other"}"#) == nil)
        #expect(read(#"{"type":"state","state":"live"}"#) == .state(live: true, now: .listening))
    }

    @Test func afterALostConnectionItComesBackToTheSameCallAndSaysWhatWasHeardMeanwhile() async throws {
        let rig = Rig()
        let first = try await rig.exchange.channel(0)
        first.tell(#"{"type":"state","state":"live"}"#)
        let kept = VoiceHeard(fromMs: 0, toMs: 400, text: "已经留下的", isFinal: true)
        let sent = VoiceHeard(fromMs: 500, toMs: 900, text: "发过没确认的", isFinal: true)
        await rig.line.take(.sound(second))
        await rig.line.take(.heard(kept))
        await rig.line.take(.heard(sent))
        try await until { first.frames.contains(.heard(sent)) }
        first.tell(#"{"type":"kept","throughMs":450,"ownerMessageId":"m1","reply":null,"replyMessageId":null}"#)
        try await until { await rig.updates.all.contains { if case .kept = $0 { true } else { false } } }
        first.drop()
        try await until { first.closed }
        let meanwhile = VoiceHeard(fromMs: 1200, toMs: 1900, text: "断网时说的", isFinal: true)
        await rig.line.take(.heard(meanwhile))
        let second = try await rig.exchange.channel(1)
        #expect(second.callId == first.callId)
        try await until { second.frames.contains(.heard(meanwhile)) }
        #expect(second.frames.first == .mic(atMs: 1000))
        #expect(second.frames.contains(.heard(sent)))
        #expect(!second.frames.contains(.heard(kept)))
        try await until { await rig.updates.all.contains(.reconnecting) }
    }

    @Test func whenTheServerIsReplacedItDialsANewCallByItself() async throws {
        let rig = Rig()
        let first = try await rig.exchange.channel(0)
        let handled = VoiceHeard(fromMs: 0, toMs: 400, text: "旧服务器已经收下", isFinal: true)
        await rig.line.take(.heard(handled))
        try await until { first.frames.contains(.heard(handled)) }
        first.tell(#"{"type":"ended","reason":"closing"}"#)
        let second = try await rig.exchange.channel(1)
        #expect(second.callId != first.callId)
        try await until { !second.frames.isEmpty }
        #expect(!second.frames.contains(.heard(handled)))
        #expect(await !rig.updates.all.contains { if case .ended = $0 { true } else { false } })
    }

    @Test func aRefusalEndsTheCallInsteadOfTryingForever() async throws {
        let rig = Rig([.failure(DeviceAPIError.server(status: 404, code: nil))])
        try await until { await rig.updates.all.last == .ended(.failed) }
        #expect(await rig.exchange.channels.isEmpty)
    }

    @Test func aServerThatIsBrieflyAwayIsTriedAgain() async throws {
        let away = Result<Bool, Error>.failure(DeviceAPIError.server(status: 503, code: nil))
        let rig = Rig([away, away])
        let channel = try await rig.exchange.channel(0)
        try await until { !channel.frames.isEmpty }
        channel.tell(#"{"type":"state","state":"live"}"#)
        try await until { await rig.updates.all.contains { if case .live = $0 { true } else { false } } }
        #expect(await rig.updates.all.filter { $0 == .reconnecting }.count == 2)
    }

    @Test func itGivesUpWhenNothingAnswersForTooLong() async throws {
        let away = Result<Bool, Error>.failure(DeviceAPIError.server(status: 503, code: nil))
        let clock = MinuteHand()
        let rig = Rig(Array(repeating: away, count: 200), now: { clock.nextMinute() })
        try await until { await rig.updates.all.last == .ended(.failed) }
    }

    @Test func endingTellsTheServerAndWaitsForItsGoodbye() async throws {
        let (goodbye, stopWaiting) = AsyncStream.makeStream(of: Void.self)
        let rig = Rig(pause: { _ in for await _ in goodbye {} })
        let channel = try await rig.exchange.channel(0)
        try await until { !channel.frames.isEmpty }
        let ending = Task { await rig.line.hangUp() }
        try await until { channel.frames.last == .end }
        channel.tell(#"{"type":"kept","throughMs":10,"ownerMessageId":"m1","reply":null,"replyMessageId":null}"#)
        channel.tell(#"{"type":"ended","reason":"owner"}"#)
        try await until { await rig.updates.all.last == .ended(.owner) }
        #expect(await rig.updates.all.contains { if case .kept = $0 { true } else { false } })
        stopWaiting.finish()
        await ending.value
    }

    @Test func endingWithoutAGoodbyeStillEndsTheCall() async throws {
        let rig = Rig()
        let channel = try await rig.exchange.channel(0)
        try await until { !channel.frames.isEmpty }
        await rig.line.hangUp()
        try await until { await rig.updates.all.last == .ended(.owner) }
        #expect(channel.closed)
    }

    @Test func aSlowNetworkDropsOldSoundInsteadOfFallingBehind() async throws {
        let rig = Rig([.success(true)])
        let slow = try await rig.exchange.channel(0)
        for _ in 0 ..< 10 { await rig.line.take(.sound(second)) }
        #expect(await rig.line.waitingSoundMs <= VoiceCallPatience().backlogMs + 1_000)
        #expect(slow.sent.isEmpty)
    }
}
