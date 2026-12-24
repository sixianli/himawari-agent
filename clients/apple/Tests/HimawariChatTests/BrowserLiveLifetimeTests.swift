import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private final class SlowToOpenChannel: BrowserLiveChannel, @unchecked Sendable {
    private let lock = NSLock()
    private let events: AsyncStream<BrowserLiveEvent>
    private let feed: AsyncStream<BrowserLiveEvent>.Continuation
    private var commands: [BrowserLiveCommand] = []
    private var open = false
    private var closed = false

    init() {
        (events, feed) = AsyncStream.makeStream()
    }

    var sent: [BrowserLiveCommand] { lock.withLock { commands } }
    var isClosed: Bool { lock.withLock { closed } }

    func say(_ event: BrowserLiveEvent) {
        lock.withLock { open = true }
        feed.yield(event)
    }

    func send(_ command: BrowserLiveCommand) async throws {
        lock.withLock { commands.append(command) }
        if case .control(.takeover) = command { feed.yield(.control(mode: .takeover, secondsLeft: nil, reason: nil)) }
    }

    func receive() async throws -> BrowserLiveEvent? {
        let stream = events
        return await Task.detached {
            for await event in stream { return event }
            return nil
        }.value
    }

    func close() {
        let hangsUp = lock.withLock {
            closed = open
            return open
        }
        if hangsUp { feed.finish() }
    }
}

@MainActor
struct BrowserLiveLifetimeTests {
    private let size = BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)

    private func model(_ channels: [SlowToOpenChannel]) -> BrowserLiveModel {
        let left = Waiting(channels)
        return BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: "run", browser: .public, takeOver: true),
            connect: { _, _, _ in try left.next() },
            handBack: nil,
            pause: { _ in }
        )
    }

    private func soon(_ holds: () -> Bool) async -> Bool {
        for _ in 0..<500 {
            if holds() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return holds()
    }

    @Test("[I-261218-m2at] a finger still reaches the page when the screen shows the page twice while it opens")
    func theLastScreenToShowThePageKeepsItsConnection() async {
        let first = SlowToOpenChannel()
        let second = SlowToOpenChannel()
        let live = model([first, second])
        let gone = Task { await live.run(size: size) }
        try? await Task.sleep(for: .milliseconds(20))
        let shown = Task { await live.run(size: size) }
        try? await Task.sleep(for: .milliseconds(20))
        gone.cancel()
        first.say(.ready(mode: .view, url: nil))
        second.say(.ready(mode: .view, url: nil))
        #expect(await soon { live.mode == .takeover })
        await live.tap(x: 0.5, y: 0.5)
        #expect(second.sent.contains(.tap(x: 0.5, y: 0.5)))
        #expect(!first.sent.contains(.control(.takeover)))
        await gone.value
        #expect(first.isClosed)
        #expect(!second.isClosed)
        shown.cancel()
        await shown.value
        #expect(second.isClosed)
    }

    @Test("[I-261218-m2at] the owner is still in control when the screen drops the page and shows it again")
    func showingThePageAgainTakesOverAgain() async {
        let first = SlowToOpenChannel()
        let second = SlowToOpenChannel()
        let live = model([first, second])
        let gone = Task { await live.run(size: size) }
        first.say(.ready(mode: .view, url: nil))
        #expect(await soon { live.mode == .takeover })
        gone.cancel()
        await gone.value
        #expect(first.isClosed)
        let shown = Task { await live.run(size: size) }
        second.say(.ready(mode: .view, url: nil))
        #expect(await soon { second.sent.contains(.control(.takeover)) && live.mode == .takeover })
        await live.press(.down, x: 0.1, y: 0.2)
        #expect(second.sent.contains(.press(.down, x: 0.1, y: 0.2)))
        shown.cancel()
        await shown.value
    }
}

private final class Waiting: @unchecked Sendable {
    private let lock = NSLock()
    private var channels: [SlowToOpenChannel]

    init(_ channels: [SlowToOpenChannel]) {
        self.channels = channels
    }

    func next() throws -> SlowToOpenChannel {
        try lock.withLock {
            guard !channels.isEmpty else { throw URLError(.notConnectedToInternet) }
            return channels.removeFirst()
        }
    }
}
