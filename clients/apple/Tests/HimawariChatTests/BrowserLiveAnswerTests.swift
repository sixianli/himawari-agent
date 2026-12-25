import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private final class OpenChannel: BrowserLiveChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var commands: [BrowserLiveCommand] = []

    var sent: [BrowserLiveCommand] {
        lock.withLock { commands }
    }

    func send(_ command: BrowserLiveCommand) async throws {
        lock.withLock { commands.append(command) }
    }

    func receive() async throws -> BrowserLiveEvent? {
        try await Task.sleep(for: .seconds(3600))
        return nil
    }

    func close() {}
}

@MainActor
struct BrowserLiveAnswerTests {
    private func driving(_ channel: OpenChannel, runId: String? = nil, handBack: BrowserHandBack? = nil) async throws -> (BrowserLiveModel, Task<Void, Never>) {
        let model = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: runId, browser: .public, takeOver: true),
            connect: { _, _ in channel },
            handBack: handBack
        )
        let running = Task { await model.run(size: BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)) }
        try await Task.sleep(for: .milliseconds(50))
        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        return (model, running)
    }

    private func ask(_ json: String) throws -> BrowserLiveAsk {
        guard case let .ask(ask) = try #require(BrowserLiveEvent.decode(Data(json.utf8))) else { throw CocoaError(.coderInvalidValue) }
        return ask
    }

    private var menu: String { #"{"type":"ask","id":"menu","kind":"choose","options":[{"value":"0","label":"1 人","disabled":false,"selected":true}]}"# }
    private var papers: String { #"{"type":"ask","id":"papers","kind":"file","accept":"","multiple":true,"maxBytes":40000}"# }

    @Test func theFirstAnswerCountsAndTheKeyboardMakesWayForTheQuestion() async throws {
        let channel = OpenChannel()
        let (model, running) = try await driving(channel)
        defer { running.cancel() }
        await model.apply(.focus(editable: true, box: nil), on: channel)
        #expect(model.typing)
        let menu = try ask(menu)
        await model.apply(.ask(menu), on: channel)
        #expect(model.ask == menu)
        #expect(!model.typing)
        await model.answer(menu, with: "0")
        await model.answer(menu, with: nil)
        #expect(model.ask == nil)
        #expect(channel.sent.filter { if case .answer = $0 { true } else { false } } == [.answer(id: "menu", value: "0")])
    }

    @Test func aQuestionGoesAwayWhenThePageTakesItBackOrTheOwnerGivesTheBrowserBack() async throws {
        let channel = OpenChannel()
        let (model, running) = try await driving(channel)
        defer { running.cancel() }
        let menu = try ask(menu)
        await model.apply(.ask(menu), on: channel)
        await model.apply(.asked(id: "another", failed: false), on: channel)
        #expect(model.ask == menu)
        await model.apply(.asked(id: "menu", failed: false), on: channel)
        #expect(model.ask == nil)
        #expect(model.notice == nil)
        await model.apply(.ask(menu), on: channel)
        await model.giveBack()
        #expect(model.ask == nil)
    }

    private func watching(_ channel: OpenChannel, takeOver: Bool = false) async throws -> (BrowserLiveModel, Task<Void, Never>) {
        let model = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, browser: .public, takeOver: takeOver),
            connect: { _, _ in channel },
            handBack: nil
        )
        let running = Task { await model.run(size: BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)) }
        try await Task.sleep(for: .milliseconds(50))
        await model.apply(.ready(mode: .view, url: nil), on: channel)
        return (model, running)
    }

    private var frame: BrowserLiveEvent {
        get throws { try #require(BrowserLiveEvent.decode(Data(#"{"type":"frame","data":"AA==","width":402,"height":720,"url":"https://a.example/"}"#.utf8))) }
    }

    private func touches(_ channel: OpenChannel) -> [BrowserLiveCommand] {
        channel.sent.filter {
            switch $0 {
            case .ack, .frame: false
            default: true
            }
        }
    }

    @Test func theFirstTouchTakesThePageAndReachesItInTheOrderTheFingerMoved() async throws {
        let channel = OpenChannel()
        let (model, running) = try await watching(channel)
        defer { running.cancel() }
        try await model.apply(frame, on: channel)
        #expect(model.mode == .view)
        model.inOrder { await $0.press(.down, x: 0.1, y: 0.5) }
        model.inOrder { await $0.press(.move, x: 0.2, y: 0.5) }
        await model.inOrder { await $0.press(.up, x: 0.3, y: 0.5) }.value
        #expect(model.mode == .takeover)
        #expect(touches(channel) == [.control(.takeover), .press(.down, x: 0.1, y: 0.5), .press(.move, x: 0.2, y: 0.5), .press(.up, x: 0.3, y: 0.5)])
    }

    @Test func aTouchBeforeThereIsAPageAndAFingerThatOnlyLiftsTakeNothing() async throws {
        let channel = OpenChannel()
        let (model, running) = try await watching(channel)
        defer { running.cancel() }
        await model.tap(x: 0.5, y: 0.5)
        try await model.apply(frame, on: channel)
        await model.press(.up, x: 0.5, y: 0.5)
        await model.type("a")
        #expect(model.mode == .view)
        #expect(touches(channel).isEmpty)
    }

    @Test func changingTheShapeTakesThePageWhileOpeningAPageAgainThatNeverCameDoesNot() async throws {
        let channel = OpenChannel()
        let (model, running) = try await watching(channel)
        defer { running.cancel() }
        await model.apply(.sight(BrowserSight(phase: .unanswered, site: "a.example")), on: channel)
        await model.openAgain()
        #expect(model.mode == .view)
        await model.apply(.sight(BrowserSight(phase: .shown, site: "a.example")), on: channel)
        try await model.apply(frame, on: channel)
        let phone = OwnerScreen(width: 402, height: 720.5, scale: 3, mobile: true)
        await model.reshape(phone, desk: true)
        await model.openAgain()
        #expect(model.mode == .takeover)
        #expect(touches(channel) == [.openAgain, .control(.takeover), .shape(phone, desk: true), .openAgain])
    }

    @Test func himawariStandsAsideOnlyWhenItWasUsingThePageOrAskedForTheOwner() async throws {
        let channel = OpenChannel()
        let (model, running) = try await watching(channel)
        defer { running.cancel() }
        try await model.apply(frame, on: channel)
        #expect(!model.himawariStands(aside: .working))
        await model.tap(x: 0.5, y: 0.5)
        #expect(model.himawariStands(aside: .working))
        #expect(!model.himawariStands(aside: .idle))
        await model.apply(.sight(BrowserSight(phase: .shown, himawariWaits: true)), on: channel)
        #expect(model.himawariStands(aside: .idle))

        let (asked, askedRunning) = try await driving(OpenChannel())
        defer { askedRunning.cancel() }
        #expect(asked.himawariStands(aside: .idle))
    }

    @Test func givingBackHandsThePageToHimawariOnce() async throws {
        let channel = OpenChannel()
        var handedBack = 0
        let (model, running) = try await driving(channel, runId: "run", handBack: { _ in handedBack += 1 })
        defer { running.cancel() }
        await model.giveBack()
        #expect(model.mode == .view)
        #expect(channel.sent.contains(.control(.view)))
        await model.giveBack()
        #expect(handedBack == 1)
    }

    @Test func lookingAtTheLeftCardAndPuttingThePictureAwayKeepsTheCardWhileATouchHandsItBack() async throws {
        let channel = OpenChannel()
        var handedBack: [String?] = []
        func opened() async throws -> (BrowserLiveModel, Task<Void, Never>) {
            let model = BrowserLiveModel(
                opening: BrowserLiveOpening(threadId: "thread", runId: "run", browser: .public, takeOver: true, card: "card"),
                connect: { _, _ in channel },
                handBack: { handedBack.append($0.card) }
            )
            let running = Task { await model.run(size: BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)) }
            try await Task.sleep(for: .milliseconds(50))
            await model.apply(.ready(mode: .view, url: nil), on: channel)
            await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
            try await model.apply(frame, on: channel)
            return (model, running)
        }
        let (looked, lookedRunning) = try await opened()
        defer { lookedRunning.cancel() }
        await looked.putAway()
        #expect(looked.mode == .view)
        #expect(channel.sent.contains(.control(.view)))
        #expect(handedBack.isEmpty)

        let (used, usedRunning) = try await opened()
        defer { usedRunning.cancel() }
        await used.tap(x: 0.5, y: 0.5)
        await used.putAway()
        #expect(handedBack == ["card"])
    }

    @Test func answeringTheCardUnderAPageTheOwnerWasAlreadyWatchingAlsoKeepsItUntilATouch() async throws {
        let channel = OpenChannel()
        var handedBack = 0
        let (model, running) = try await driving(channel, runId: "run", handBack: { _ in handedBack += 1 })
        defer { running.cancel() }
        await model.apply(.ready(mode: .view, url: nil), on: channel)
        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        try await model.apply(frame, on: channel)
        await model.tap(x: 0.5, y: 0.5)
        await model.takeOver(spot: "e3", card: "card")
        await model.putAway()
        #expect(handedBack == 0)

        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        await model.tap(x: 0.5, y: 0.5)
        await model.putAway()
        #expect(handedBack == 1)
    }

    @Test func filesGoInPartsThenTheAnswerAndTheOwnerIsToldWhenThePageDidNotTakeThem() async throws {
        let channel = OpenChannel()
        let (model, running) = try await driving(channel)
        defer { running.cancel() }
        let papers = try ask(papers)
        await model.apply(.ask(papers), on: channel)
        let photo = Data(repeating: 7, count: 40_000)
        await model.answer(papers, files: [BrowserLiveFile(name: "a.jpeg", data: photo), BrowserLiveFile(name: "b.pdf", data: Data([1]))])
        let asked = channel.sent.suffix(4)
        #expect(Array(asked) == [
            .file(id: "papers", index: 0, name: "a.jpeg", offset: 0, data: photo.prefix(32_768)),
            .file(id: "papers", index: 0, name: "a.jpeg", offset: 32_768, data: photo.suffix(7_232)),
            .file(id: "papers", index: 1, name: "b.pdf", offset: 0, data: Data([1])),
            .answer(id: "papers", value: ""),
        ])
        #expect(model.sending?.share == 1)
        await model.apply(.asked(id: "papers", failed: true), on: channel)
        #expect(model.sending == nil)
        #expect(model.notice == .notFilled)
        await model.tap(x: 0.5, y: 0.5)
        #expect(model.notice == nil)
    }

    @Test func aFileOverTheLimitIsNotSentAndTheOwnerIsToldTheLimit() async throws {
        let channel = OpenChannel()
        let (model, running) = try await driving(channel)
        defer { running.cancel() }
        let papers = try ask(papers)
        await model.apply(.ask(papers), on: channel)
        await model.answer(papers, files: [BrowserLiveFile(name: "big.mov", data: Data(repeating: 0, count: 40_001))])
        #expect(channel.sent.last == .answer(id: "papers", value: nil))
        #expect(!channel.sent.contains { if case .file = $0 { true } else { false } })
        #expect(model.notice == .fileTooBig(40_000))
    }
}
