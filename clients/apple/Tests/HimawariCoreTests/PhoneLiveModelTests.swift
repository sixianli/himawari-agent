import Foundation
import XCTest
@testable import HimawariCore

private final class ScriptedLine: PhoneLiveChannel, @unchecked Sendable {
    private struct Lost: Error {}
    private let events: AsyncThrowingStream<PhoneLiveEvent, Error>
    private let feed: AsyncThrowingStream<PhoneLiveEvent, Error>.Continuation
    private let lock = NSLock()
    private var commands: [PhoneLiveCommand] = []
    private var voices: [Data] = []

    init() { (events, feed) = AsyncThrowingStream.makeStream() }

    var sent: [PhoneLiveCommand] { lock.withLock { commands } }
    var spoken: [Data] { lock.withLock { voices } }

    func tell(_ event: PhoneLiveEvent) { feed.yield(event) }
    func breakOff() { feed.finish(throwing: Lost()) }
    func send(_ command: PhoneLiveCommand) async throws { lock.withLock { commands.append(command) } }
    func send(voice: Data) async throws { lock.withLock { voices.append(voice) } }
    func receive() async throws -> PhoneLiveEvent? {
        for try await event in events { return event }
        return nil
    }
    func close() { feed.finish() }
}

private final class Gear: PhoneLiveGear, @unchecked Sendable {
    private struct Denied: Error {}
    private let lock = NSLock()
    private var heard: [Data] = []
    private var hushes = 0
    private var microphone: (@Sendable (Data) -> Void)?
    private var closed = false
    private let denied: Bool

    init(denied: Bool = false) { self.denied = denied }

    var played: [Data] { lock.withLock { heard } }
    var hushed: Int { lock.withLock { hushes } }
    var microphoneOpen: Bool { lock.withLock { microphone != nil } }
    var isClosed: Bool { lock.withLock { closed } }

    func say(_ sound: Data) { lock.withLock { microphone }?(sound) }
    func play(_ voice: PhoneLiveEvent.Voice, _ sound: Data) { lock.withLock { heard.append(sound) } }
    func hush() { lock.withLock { hushes += 1 } }
    func openMicrophone(_ captured: @escaping @Sendable (Data) -> Void) async throws {
        if denied { throw Denied() }
        lock.withLock { microphone = captured }
    }
    func closeMicrophone() async { lock.withLock { microphone = nil } }
    func close() async { lock.withLock { closed = true } }
}

private actor Office {
    private var lines: [ScriptedLine]
    private(set) var answers: [String] = []
    private(set) var hangUps = 0
    private var over = false
    private let refuses: Bool

    init(_ lines: [ScriptedLine], refuses: Bool = false) {
        self.lines = lines
        self.refuses = refuses
    }

    func finish() { over = true }
    func connect() throws -> PhoneLiveChannel {
        guard !lines.isEmpty else { throw DeviceAPIError.server(status: 502, code: nil) }
        return lines.removeFirst()
    }
    func isOver() -> Bool { over }
    func answer(_ question: String, _ yes: Bool) throws {
        if refuses { throw DeviceAPIError.server(status: 409, code: nil) }
        answers.append("\(question) \(yes)")
    }
    func hangUp() throws {
        if refuses { throw DeviceAPIError.server(status: 409, code: nil) }
        hangUps += 1
    }
}

@MainActor
final class PhoneLiveModelTests: XCTestCase {
    private let offer = PhoneOffer(date: "2027-01-16", time: "20:30", people: 2)

    private func call(said: [PhoneTurn] = [], question: String? = nil) -> PhoneLiveEvent {
        .call(PhoneLiveCall(callId: "c-1", shop: "鮨みなと", said: said, question: question.map { .init(id: $0, answerBy: .distantFuture, offer: offer) }))
    }

    private func model(_ office: Office, _ gear: Gear = Gear()) -> (PhoneLiveModel, Task<Void, Never>) {
        let model = PhoneLiveModel(
            opening: PhoneCallOpening(callId: "c-1", shop: "鮨みなと"),
            actions: PhoneLiveActions(
                connect: { _ in try await office.connect() },
                isOver: { _ in await office.isOver() },
                answer: { _, question, yes in try await office.answer(question, yes) },
                hangUp: { _ in try await office.hangUp() }
            ),
            gear: gear,
            pause: { _ in await Task.yield() }
        )
        return (model, Task { await model.run() })
    }

    private func eventually(_ what: String, _ happened: () -> Bool) async {
        for _ in 0..<2000 {
            if happened() { return }
            try? await Task.sleep(for: .milliseconds(1))
        }
        XCTFail("never happened: \(what)")
    }

    func testTheWordsAppearAsTheyAreSaidAndTheScreenEndsWithTheCall() async {
        let line = ScriptedLine()
        let gear = Gear()
        let (model, run) = model(Office([line]), gear)
        line.tell(.call(nil))
        line.tell(call(said: [PhoneTurn(speaker: .shop, words: "はい", meaning: "您好")]))
        await eventually("the first line") { model.call?.said.count == 1 }
        XCTAssertEqual(model.phase, .live, "a call that had not started yet was taken for one that is over")
        line.tell(.call(nil))
        await run.value
        XCTAssertEqual(model.phase, .over)
        XCTAssertEqual(model.call?.said.count, 1, "the last words disappeared with the call")
        XCTAssertTrue(gear.isClosed)
    }

    func testSoundIsPlayedOnlyWhileTheOwnerListensAndAskedForAgainAfterTheLineBreaks() async {
        let first = ScriptedLine()
        let second = ScriptedLine()
        let gear = Gear()
        let (model, run) = model(Office([first, second]), gear)
        first.tell(call())
        await eventually("the call") { model.phase == .live }
        first.tell(.sound(.shop, Data([1, 1])))
        first.tell(call(said: [PhoneTurn(speaker: .shop, words: "はい")]))
        await eventually("the words after the sound") { model.call?.said.count == 1 }
        XCTAssertEqual(gear.played, [], "sound was played before the owner asked for it")
        await model.setListening(true)
        XCTAssertEqual(first.sent, [.listen(true)])
        first.tell(.sound(.shop, Data([2, 2])))
        await eventually("the sound") { gear.played == [Data([2, 2])] }
        first.breakOff()
        await eventually("listening again") { second.sent == [.listen(true)] }
        second.tell(call())
        await eventually("live again") { model.phase == .live }
        second.tell(.call(nil))
        await run.value
    }

    func testTakingOverSendsTheOwnersVoiceAndABrokenLineGivesTheCallBack() async {
        let first = ScriptedLine()
        let second = ScriptedLine()
        let gear = Gear()
        let (model, run) = model(Office([first, second]), gear)
        first.tell(call())
        await eventually("the call") { model.phase == .live }
        await model.setTakingOver(true)
        XCTAssertEqual(first.sent, [.listen(true), .takeOver(true)])
        gear.say(Data([3, 3]))
        await eventually("the owner's voice") { first.spoken == [Data([3, 3])] }
        first.breakOff()
        await eventually("the line to come back") { second.sent == [.listen(true)] }
        XCTAssertFalse(model.takingOver, "the screen says the owner is speaking on a line that broke")
        XCTAssertFalse(gear.microphoneOpen, "the microphone stayed open")
        second.tell(call())
        await eventually("live again") { model.phase == .live }
        await model.setTakingOver(true)
        await model.setTakingOver(false)
        XCTAssertEqual(second.sent.suffix(2), [.takeOver(true), .takeOver(false)])
        XCTAssertFalse(gear.microphoneOpen)
        second.tell(.call(nil))
        await run.value
    }

    func testWithoutAMicrophoneTheCallStaysWithHimawari() async {
        let line = ScriptedLine()
        let (model, run) = model(Office([line]), Gear(denied: true))
        line.tell(call())
        await eventually("the call") { model.phase == .live }
        await model.setTakingOver(true)
        XCTAssertEqual(model.notice, .noMicrophone)
        XCTAssertFalse(model.takingOver)
        XCTAssertFalse(line.sent.contains(.takeOver(true)), "the shop was told the owner is coming")
        line.tell(.call(nil))
        await run.value
    }

    func testAnAnsweredQuestionGoesAwayAndOneThatDidNotGetThroughComesBack() async {
        let line = ScriptedLine()
        let office = Office([line])
        let (model, run) = model(office)
        line.tell(call(question: "q-1"))
        await eventually("the question") { model.question?.id == "q-1" }
        await model.answer(true)
        XCTAssertNil(model.question)
        let answers = await office.answers
        XCTAssertEqual(answers, ["q-1 true"])
        line.tell(call())
        line.tell(call(question: "q-2"))
        await eventually("the next question") { model.question?.id == "q-2" }
        line.tell(.call(nil))
        await run.value

        let other = ScriptedLine()
        let (refused, refusedRun) = self.model(Office([other], refuses: true))
        other.tell(call(question: "q-1"))
        await eventually("the question") { refused.question?.id == "q-1" }
        await refused.answer(true)
        XCTAssertEqual(refused.question?.id, "q-1")
        XCTAssertEqual(refused.notice, .notAnswered)
        await refused.hangUp()
        XCTAssertEqual(refused.notice, .notHungUp)
        XCTAssertEqual(refused.phase, .live, "the screen closed on a call that is still going")
        other.tell(.call(nil))
        await refusedRun.value
    }

    func testHangingUpEndsTheScreenAndWordsReachHimawariOnlyWhileTheCallIsOn() async {
        let line = ScriptedLine()
        let office = Office([line])
        let (model, run) = model(office)
        let early = await model.write("问停车场")
        XCTAssertFalse(early)
        XCTAssertEqual(model.notice, .notWritten)
        line.tell(call())
        await eventually("the call") { model.phase == .live }
        let empty = await model.write("  ")
        XCTAssertFalse(empty)
        let written = await model.write(" 问停车场 ")
        XCTAssertTrue(written)
        XCTAssertEqual(line.sent, [.write("问停车场")])
        await model.hangUp()
        await run.value
        XCTAssertEqual(model.phase, .over)
        let hangUps = await office.hangUps
        XCTAssertEqual(hangUps, 1)
    }

    func testACallThatEndedBeforeTheScreenOpenedEndsTheScreen() async {
        let line = ScriptedLine()
        let office = Office([line])
        await office.finish()
        let (model, run) = model(office)
        line.tell(.call(nil))
        await run.value
        XCTAssertEqual(model.phase, .over)
    }
}
