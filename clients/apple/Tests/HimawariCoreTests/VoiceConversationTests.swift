import Foundation
@testable import HimawariCore
import XCTest

private final class StagedSound: VoiceCallSpeaker, @unchecked Sendable {
    let tail = AsyncStream<Int>.makeStream()
    func begin(reply: Int) {}
    func play(_ sound: Data) {}
    func pause() {}
    func resume() {}
    func stop() -> Int { 0 }
    func finishPlaying(reply: Int) async {
        for await finished in tail.stream where finished == reply { return }
    }
}

private final class SilentVoice: VoiceSpeech {
    func sound(saying sentence: String) -> AsyncStream<Data> { AsyncStream { $0.finish() } }
}

private final class StagedGear: VoiceCallGear, @unchecked Sendable {
    let captured: AsyncStream<VoiceCaptured>
    let news: AsyncStream<VoiceGearNews>
    let sound = StagedSound()
    let microphone: AsyncStream<VoiceCaptured>.Continuation
    let tell: AsyncStream<VoiceGearNews>.Continuation
    private let neverOpens: Bool
    private let neverFinishesWords: Bool
    private let trouble: VoiceCallProblem?
    private let firstSound: AsyncStream<Void>?

    init(neverOpens: Bool = false, neverFinishesWords: Bool = false, trouble: VoiceCallProblem? = nil, firstSound: AsyncStream<Void>? = nil) {
        self.trouble = trouble
        self.firstSound = firstSound
        self.neverOpens = neverOpens
        self.neverFinishesWords = neverFinishesWords
        (captured, microphone) = AsyncStream.makeStream(of: VoiceCaptured.self)
        (news, tell) = AsyncStream.makeStream(of: VoiceGearNews.self)
    }

    var speaker: VoiceCallSpeaker { sound }
    var speech: VoiceSpeech { SilentVoice() }
    func mayListen() async -> Bool { true }
    func open() async throws {
        if neverOpens { await Self.forever() }
        if let firstSound { for await _ in firstSound { break } }
        if let trouble {
            microphone.yield(.condition(VoiceGearCondition(microphone: "direct-nothing-build-refused--10875", words: "ready")))
            throw trouble
        }
    }
    func settle(throughMs: Int) {}
    func mute(_ muted: Bool) {}
    func levels() -> [Double] { [] }
    func close() async {}
    func finishWords() async { if neverFinishesWords { await Self.forever() } }

    private static func forever() async {
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(60)) }
    }
}

private final class StagedChannel: VoiceCallChannel, @unchecked Sendable {
    private let arrivals: AsyncStream<VoiceCallArrival>
    let server: AsyncStream<VoiceCallArrival>.Continuation

    let frames: AsyncStream<VoiceCallFrame>
    private let sent: AsyncStream<VoiceCallFrame>.Continuation

    init() {
        (arrivals, server) = AsyncStream.makeStream(of: VoiceCallArrival.self)
        (frames, sent) = AsyncStream.makeStream(of: VoiceCallFrame.self)
    }

    func send(_ frame: VoiceCallFrame) async throws { sent.yield(frame) }
    func send(sound: Data) async throws {}
    func receive() async throws -> VoiceCallArrival? {
        for await arrival in arrivals { return arrival }
        return nil
    }
    func close() { server.finish() }
}

@MainActor
final class VoiceConversationTests: XCTestCase {
    private let gear = StagedGear()
    private let channel = StagedChannel()

    private func call() async -> VoiceConversation {
        let conversation = VoiceConversation(
            connect: { [channel] _, _ in channel },
            usage: { VoiceUsage(spokenSeconds: 0, leftSeconds: nil, usedMicros: 0, creditMicros: 0, usedUp: false, resetsAt: "") },
            gear: { [gear] in gear }
        )
        conversation.start(in: "main")
        channel.server.yield(.news(.state(live: true)))
        await until { conversation.connection == .live }
        return conversation
    }

    private func until(_ met: () -> Bool) async {
        for _ in 0 ..< 400 where !met() { try? await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(met())
    }

    func testItCountsAsSpeakingUntilTheLastSoundIsHeardNotWhenTheServerFinishesSending() async {
        let conversation = await call()
        channel.server.yield(.news(.speaking(reply: 1, readsMessageId: nil)))
        await until { conversation.speaking }
        channel.server.yield(.news(.said(reply: 1)))
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(conversation.status(working: false, ownerAwaited: false), .speaking)
        gear.sound.tail.continuation.yield(1)
        await until { !conversation.speaking }
    }

    func testMutingFromTheHeadphonesOrAnIncomingCallShowsInTheCall() async {
        let conversation = await call()
        gear.tell.yield(.muted(true))
        await until { conversation.status(working: false, ownerAwaited: false) == .muted }
        gear.tell.yield(.muted(false))
        await until { conversation.status(working: false, ownerAwaited: false) == .listening }
    }

    func testLosingTheMicrophoneForGoodEndsTheCallAndSaysWhy() async {
        let conversation = await call()
        gear.tell.yield(.lost)
        await until { !conversation.active }
        XCTAssertEqual(conversation.notice, .microphoneFailed)
    }

    private func conversation(gears: [StagedGear], channels: [StagedChannel], patience: VoiceCallPatience = VoiceCallPatience()) -> VoiceConversation {
        var gears = gears
        let waiting = AsyncStream<StagedChannel>.makeStream()
        channels.forEach { waiting.continuation.yield($0) }
        return VoiceConversation(
            connect: { _, _ in
                for await channel in waiting.stream { return channel }
                throw CancellationError()
            },
            usage: { VoiceUsage(spokenSeconds: 0, leftSeconds: nil, usedMicros: 0, creditMicros: 0, usedUp: false, resetsAt: "") },
            gear: { gears.removeFirst() },
            patience: patience,
            lingerSeconds: 0.2
        )
    }

    func testTheNextCallConnectsEvenIfTheLastCallNeverFinishesItsWords() async {
        let channels = [StagedChannel(), StagedChannel()]
        channels.forEach { $0.server.yield(.news(.state(live: true))) }
        let conversation = conversation(gears: [StagedGear(neverFinishesWords: true), StagedGear()], channels: channels)
        for _ in 0 ..< 2 {
            conversation.start(in: "main")
            await until { conversation.connection == .live }
            conversation.hangUp()
        }
    }

    func testItIsListeningAsSoonAsTheMicrophoneIsOpenAndSaysWhichVoiceItUses() async {
        let channel = StagedChannel()
        let conversation = conversation(gears: [StagedGear()], channels: [channel])
        conversation.start(in: "main")
        XCTAssertEqual(conversation.status(working: false, ownerAwaited: false), .opening)
        await until { conversation.status(working: false, ownerAwaited: false) == .listening }
        XCTAssertNil(conversation.voiceNote)
        channel.server.yield(.news(.state(live: true, voice: .phone(why: nil))))
        await until { conversation.voiceNote == .betterComing }
        channel.server.yield(.news(.state(live: true, voice: .machine)))
        await until { conversation.voiceNote == .better }
        await until { conversation.voiceNote == nil }
        channel.server.yield(.news(.state(live: true, voice: .phone(why: .credit))))
        await until { conversation.voiceNote == .phoneNoTime }
        XCTAssertEqual(conversation.status(working: false, ownerAwaited: false), .listening)
        conversation.hangUp()
    }

    func testABetterVoiceIsNotPromisedForever() async {
        let channel = StagedChannel()
        let conversation = conversation(gears: [StagedGear()], channels: [channel], patience: VoiceCallPatience(betterVoiceSeconds: 1))
        conversation.start(in: "main")
        channel.server.yield(.news(.state(live: true, voice: .phone(why: nil))))
        await until { conversation.voiceNote == .phone }
        XCTAssertEqual(conversation.status(working: false, ownerAwaited: false), .listening)
        conversation.hangUp()
    }

    func testAMicrophoneThatHandsOverNoSoundIsSaidInTheCallUntilItDoes() async {
        let conversation = await call()
        gear.tell.yield(.deaf(true))
        await until { conversation.voiceNote == .deaf }
        XCTAssertTrue(conversation.active)
        gear.tell.yield(.deaf(false))
        await until { conversation.voiceNote == nil }
    }

    func testAServerThatNeverAnswersIsSaidToBeOutOfReachInsteadOfListening() async {
        let conversation = conversation(gears: [StagedGear()], channels: [], patience: VoiceCallPatience(answerSeconds: 1))
        conversation.start(in: "main")
        await until { conversation.connection == .live }
        await until { conversation.status(working: false, ownerAwaited: false) == .reconnecting }
        conversation.hangUp()
    }

    func testItDoesNotSayItListensBeforeTheMicrophoneGivesSound() async {
        let channel = StagedChannel()
        let sound = AsyncStream<Void>.makeStream()
        let conversation = conversation(gears: [StagedGear(firstSound: sound.stream)], channels: [channel])
        conversation.start(in: "main")
        channel.server.yield(.news(.state(live: true, voice: .phone(why: nil))))
        await until { conversation.voice == .phone(why: nil) }
        XCTAssertEqual(conversation.status(working: false, ownerAwaited: false), .opening)
        XCTAssertNil(conversation.voiceNote)
        sound.continuation.yield()
        await until { conversation.status(working: false, ownerAwaited: false) == .listening }
        XCTAssertEqual(conversation.voiceNote, .betterComing)
        conversation.hangUp()
    }

    func testAMicrophoneThatFailsTellsTheServerWhichWayAndWhyBeforeHangingUp() async {
        for (trouble, name) in [(VoiceCallProblem.microphoneFailed, "failed"), (.microphoneSilent, "silent")] {
            let channel = StagedChannel()
            let conversation = conversation(gears: [StagedGear(trouble: trouble)], channels: [channel])
            conversation.start(in: "main")
            await until { !conversation.active }
            XCTAssertEqual(conversation.notice, .microphoneFailed)
            var last = ""
            for await frame in channel.frames {
                if case let .condition(condition) = frame { last = condition.microphone }
                if case .end = frame { break }
            }
            XCTAssertEqual(last, "gone-\(name)-direct-nothing-build-refused--10875")
        }
    }

    func testAMicrophoneThatNeverOpensEndsTheCallAndSaysSo() async {
        let conversation = conversation(gears: [StagedGear(neverOpens: true)], channels: [], patience: VoiceCallPatience(microphoneSeconds: 1))
        conversation.start(in: "main")
        await until { !conversation.active }
        XCTAssertEqual(conversation.notice, .microphoneFailed)
    }

    func testGrowingWordsDoNotCountAsANewRow() async {
        let conversation = await call()
        channel.server.yield(.news(.speaking(reply: 1, readsMessageId: nil)))
        channel.server.yield(.news(.saying(reply: 1, text: "会面")))
        await until { conversation.captionSpots.count == 1 }
        let spots = conversation.captionSpots
        channel.server.yield(.news(.saying(reply: 1, text: "定在下午两点")))
        await until { conversation.caption(spots[0].id) == "会面定在下午两点" }
        XCTAssertEqual(conversation.captionSpots, spots)
        channel.server.yield(.news(.stop(reply: 1)))
        await until { conversation.captionSpots.first?.cut == true }
    }

    private final class LockScreen: VoiceCallLiveSurface {
        var states: [VoiceCallLiveState] = []
        var staleAt: [Date] = []
        var ended = 0
        func show(_ state: VoiceCallLiveState, staleAt: Date) async {
            states.append(state)
            self.staleAt.append(staleAt)
        }
        func end() async { ended += 1 }
    }

    private func card(of conversation: VoiceConversation, on lockScreen: LockScreen, refreshEvery: Duration = .seconds(60)) -> VoiceCallLiveCard {
        VoiceCallLiveCard(call: conversation, status: { conversation.status(working: false, ownerAwaited: false) }, surface: lockScreen, refreshEvery: refreshEvery)
    }

    func testTheLockScreenFollowsTheCallWithoutAnyPageDrawingIt() async {
        let conversation = await call()
        let lockScreen = LockScreen()
        let card = card(of: conversation, on: lockScreen)
        await until { lockScreen.states.last?.status == .listening }
        channel.server.yield(.news(.speaking(reply: 1, readsMessageId: nil)))
        await until { lockScreen.states.last?.status == .speaking }
        conversation.mute(true)
        await until { lockScreen.states.last?.muted == true }
        XCTAssertEqual(Set(lockScreen.states.map(\.startedAt)), [conversation.startedAt])
        conversation.hangUp()
        await until { lockScreen.ended == 1 }
        withExtendedLifetime(card) {}
    }

    func testAQuietCallKeepsItsLockScreenCardFreshAndStopsOnceItEnds() async {
        let conversation = await call()
        let lockScreen = LockScreen()
        let card = card(of: conversation, on: lockScreen, refreshEvery: .milliseconds(20))
        await until { lockScreen.states.count >= 3 }
        XCTAssertEqual(Set(lockScreen.states).count, 1)
        XCTAssertEqual(lockScreen.staleAt, lockScreen.staleAt.sorted())
        XCTAssertGreaterThan(lockScreen.staleAt[2], lockScreen.staleAt[0])
        conversation.hangUp()
        await until { lockScreen.ended == 1 }
        let shown = lockScreen.states.count
        try? await Task.sleep(for: .milliseconds(80))
        XCTAssertEqual(lockScreen.states.count, shown)
        withExtendedLifetime(card) {}
    }

    func testACardLeftBehindByAnAppThatDiedIsTakenDownAtTheNextLaunch() async {
        let conversation = VoiceConversation(
            connect: { [channel] _, _ in channel },
            usage: { VoiceUsage(spokenSeconds: 0, leftSeconds: nil, usedMicros: 0, creditMicros: 0, usedUp: false, resetsAt: "") },
            gear: { [gear] in gear }
        )
        let lockScreen = LockScreen()
        let card = card(of: conversation, on: lockScreen)
        await until { lockScreen.ended == 1 }
        XCTAssertTrue(lockScreen.states.isEmpty)
        withExtendedLifetime(card) {}
    }

    func testMutingTwiceFromTheLockScreenStaysMuted() async {
        let conversation = await call()
        conversation.mute(true)
        conversation.mute(true)
        XCTAssertTrue(conversation.muted)
        conversation.mute(false)
        XCTAssertFalse(conversation.muted)
    }
}
