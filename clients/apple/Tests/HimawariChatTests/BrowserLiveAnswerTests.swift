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
            connect: { _, _, _ in channel },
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

    @Test func stoppingWhileDrivingLetsGoOfThePageWithoutHandingItBackToHimawari() async throws {
        let channel = OpenChannel()
        var handedBack = 0
        let (model, running) = try await driving(channel, runId: "run", handBack: { _ in handedBack += 1 })
        defer { running.cancel() }
        await model.letGo()
        #expect(model.mode == .view)
        #expect(channel.sent.contains(.control(.view)))
        #expect(handedBack == 0)
        await model.apply(.control(mode: .takeover, secondsLeft: nil, reason: nil), on: channel)
        await model.giveBack()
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
