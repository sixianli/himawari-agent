import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

private final class ScriptedChannel: BrowserLiveChannel, @unchecked Sendable {
    private let lock = NSLock()
    private var events: [BrowserLiveEvent?]
    private var failure: Error?
    private let staysOpen: Bool
    private var commands: [BrowserLiveCommand] = []

    init(_ events: [BrowserLiveEvent?], then failure: Error? = nil, staysOpen: Bool = false) {
        self.events = events
        self.staysOpen = staysOpen
        self.failure = failure
    }

    var sent: [BrowserLiveCommand] {
        lock.withLock { commands }
    }

    func send(_ command: BrowserLiveCommand) async throws {
        lock.withLock { commands.append(command) }
    }

    func receive() async throws -> BrowserLiveEvent? {
        if staysOpen, lock.withLock({ events.isEmpty }) { try await Task.sleep(for: .seconds(3600)) }
        let next: (BrowserLiveEvent??, Error?) = lock.withLock {
            if events.isEmpty { return (nil, failure) }
            return (events.removeFirst(), nil)
        }
        if let error = next.1 { throw error }
        return next.0 ?? nil
    }

    func close() {}
}

private final class Connections: @unchecked Sendable {
    private let lock = NSLock()
    private var channels: [ScriptedChannel]
    private var made: [ScriptedChannel] = []

    init(_ channels: [ScriptedChannel]) {
        self.channels = channels
    }

    var opened: [ScriptedChannel] {
        lock.withLock { made }
    }

    func connect() throws -> BrowserLiveChannel {
        try lock.withLock {
            guard !channels.isEmpty else { throw URLError(.notConnectedToInternet) }
            let channel = channels.removeFirst()
            made.append(channel)
            return channel
        }
    }
}

@MainActor
struct BrowserLiveReconnectTests {
    private let size = BrowserLiveSize(width: 390, height: 844, scale: 1, quality: 50)
    private let page = BrowserLiveEvent.decode(Data(#"{"type":"frame","data":"AA==","width":1280,"height":720,"url":"https://www.google.com/"}"#.utf8))

    private func model(_ connections: Connections, takeOver: Bool = false, waitsForBrowser: Bool = false, waits: WaitLog = WaitLog()) -> BrowserLiveModel {
        BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, takeOver: takeOver, waitsForBrowser: waitsForBrowser),
            connect: { _, _ in try connections.connect() },
            handBack: nil,
            pause: { seconds in waits.add(seconds) }
        )
    }

    @Test func aDroppedConnectionComesBackOnItsOwnInsteadOfSayingTheViewDisconnected() async {
        #expect(page != nil)
        let connections = Connections([
            ScriptedChannel([.ready(mode: .view, url: "about:blank"), page, nil]),
            ScriptedChannel([.ready(mode: .view, url: "https://www.google.com/"), .ended(reason: "browser_closed")]),
        ])
        let live = model(connections)
        await live.run(size: size)
        #expect(connections.opened.count == 2)
        #expect(live.phase == .ended("browser_closed"))
    }

    @Test func aNetworkErrorWhileWatchingIsRetriedWithGrowingWaits() async {
        let waits = WaitLog()
        let connections = Connections([
            ScriptedChannel([], then: URLError(.networkConnectionLost)),
            ScriptedChannel([], then: URLError(.networkConnectionLost)),
            ScriptedChannel([.ready(mode: .view, url: nil), .ended(reason: "browser_closed")]),
        ])
        let live = model(connections, waits: waits)
        await live.run(size: size)
        #expect(connections.opened.count == 3)
        #expect(waits.seconds == [DeviceEventStream.backoff(failures: 1), DeviceEventStream.backoff(failures: 2)])
        #expect(live.phase == .ended("browser_closed"))
    }

    @Test func tryingAgainAsksTheBrowserOnTheOpenConnection() async throws {
        let waiting = ScriptedChannel([.ready(mode: .view, url: nil), .sight(BrowserSight(phase: .unanswered, site: "google.com", waited: 30, attempt: 2))], staysOpen: true)
        let live = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, takeOver: false),
            connect: { _, _ in waiting },
            handBack: nil
        )
        let watching = Task { await live.run(size: size) }
        while live.sight == nil { await Task.yield() }
        await live.openAgain()
        #expect(waiting.sent.contains(.openAgain))
        watching.cancel()
        await watching.value
    }

    @Test func takingOverFromTheCardUnderThePageGoesToTheSpotOnTheOpenConnection() async throws {
        let open = ScriptedChannel([.ready(mode: .view, url: nil)], staysOpen: true)
        let live = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: "run", takeOver: false),
            connect: { _, _ in open },
            handBack: nil
        )
        await live.takeOver(spot: "e3")
        #expect(open.sent.isEmpty)
        let watching = Task { await live.run(size: size) }
        while open.sent.isEmpty { await Task.yield() }
        #expect(open.sent == [.takeOver(spot: "e3")])
        await live.takeOver(spot: "e5")
        #expect(open.sent == [.takeOver(spot: "e3"), .takeOver(spot: "e5")])
        watching.cancel()
        await watching.value
    }

    @Test func theServerSayingTheBrowserEndedIsFinalAndNotRetried() async {
        let connections = Connections([
            ScriptedChannel([.ended(reason: "BROWSER_NO_PAGE")]),
            ScriptedChannel([.ready(mode: .view, url: nil)]),
        ])
        let live = model(connections)
        await live.run(size: size)
        #expect(connections.opened.count == 1)
        #expect(live.phase == .ended("BROWSER_NO_PAGE"))
    }

    @Test func aPictureOpenedWhileTheBrowserIsStillStartingWaitsForItInsteadOfStayingBlank() async {
        let connections = Connections([
            ScriptedChannel([.ended(reason: "BROWSER_NO_PAGE")]),
            ScriptedChannel([.ended(reason: "BROWSER_NO_PAGE")]),
            ScriptedChannel([.ready(mode: .view, url: "https://www.google.com/"), .ended(reason: "browser_closed")]),
        ])
        let live = model(connections, waitsForBrowser: true)
        await live.run(size: size)
        #expect(connections.opened.count == 3)
        #expect(live.phase == .ended("browser_closed"))
    }

    @Test func aRefusedConnectionIsFinalButAServerHiccupIsRetried() {
        #expect(BrowserLiveModel.reconnects(after: "closed"))
        #expect(BrowserLiveModel.reconnects(after: "CONNECTION_FAILED"))
        #expect(BrowserLiveModel.reconnects(after: "HTTP_502"))
        #expect(BrowserLiveModel.reconnects(after: "HTTP_503"))
        #expect(!BrowserLiveModel.reconnects(after: "HTTP_404"))
        #expect(!BrowserLiveModel.reconnects(after: "BROWSER_LIVE_NOT_FOUND"))
        #expect(!BrowserLiveModel.reconnects(after: "BROWSER_NO_PAGE"))
    }

    @Test func someoneDrivingWhenTheConnectionDropsIsDrivingAgainAfterItComesBack() async {
        let connections = Connections([
            ScriptedChannel([.ready(mode: .view, url: nil), .control(mode: .takeover, secondsLeft: nil, reason: nil), nil]),
            ScriptedChannel([.ready(mode: .view, url: nil), .ended(reason: "browser_closed")]),
        ])
        let live = model(connections, takeOver: true)
        await live.run(size: size)
        #expect(connections.opened.count == 2)
        #expect(connections.opened[0].sent.first == .control(.takeover))
        #expect(connections.opened[1].sent.first == .control(.takeover))
    }

    @Test("[I-261228-mjnl] a picture left over from a lost connection says it is connecting again")
    func aPictureLeftOverFromALostConnectionSaysItIsConnectingAgain() async {
        let connections = Connections([ScriptedChannel([.ready(mode: .view, url: "https://www.google.com/"), page, nil])])
        let live = BrowserLiveModel(
            opening: BrowserLiveOpening(threadId: "thread", runId: nil, takeOver: false),
            connect: { _, _ in try connections.connect() },
            handBack: nil,
            pause: { _ in try? await Task.sleep(for: .seconds(3600)) }
        )
        let watching = Task { await live.run(size: size) }
        while live.frame == nil || live.phase == .live { await Task.yield() }
        #expect(live.phase == .connecting)
        #expect(BrowserLiveView.status(live, words: nil, standing: .idle) == BrowserLiveStatus(state: L.text("browser.live.connecting")))
        watching.cancel()
        await watching.value
    }

    @Test("[I-261223-xkg9] the picture in the chat stays connected when the next job uses the browser")
    func thePictureInTheChatStaysConnectedForTheNextJob() {
        func opening(_ runId: String) -> BrowserLiveOpening {
            BrowserLiveOpening(threadId: "thread", runId: runId, takeOver: false, waitsForBrowser: true)
        }
        let connect: BrowserLiveConnect = { _, _ in throw URLError(.notConnectedToInternet) }
        let first = BrowserLiveModel.preview(of: opening("first"), keeping: nil, connect: connect)
        #expect(BrowserLiveModel.preview(of: opening("second"), keeping: first, connect: connect) === first)
    }
}

final class WaitLog: @unchecked Sendable {
    private let lock = NSLock()
    private var waits: [TimeInterval] = []

    var seconds: [TimeInterval] {
        lock.withLock { waits }
    }

    func add(_ seconds: TimeInterval) {
        lock.withLock { waits.append(seconds) }
    }
}
