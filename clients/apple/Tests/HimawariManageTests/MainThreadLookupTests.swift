import Foundation
import HimawariCore
import Testing
@testable import HimawariManage

private actor FlakyMainServer: DeviceTransport {
    private(set) var calls = 0
    private var failuresLeft: Int

    init(failuresLeft: Int) {
        self.failuresLeft = failuresLeft
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        try await answer()
    }

    private func answer() throws -> DeviceResponse {
        calls += 1
        if failuresLeft > 0 {
            failuresLeft -= 1
            throw URLError(.cannotConnectToHost)
        }
        return DeviceResponse(status: 200, body: Data(#"{"payload":{"thread":{"threadId":"thread-main","title":"主对话"},"snapshotRef":"s1","generatedAt":"2026-12-07T00:00:00Z"}}"#.utf8))
    }
}

@MainActor
struct MainThreadLookupTests {
    private func lookup(_ server: FlakyMainServer, store: LocalStore = MemoryLocalStore()) -> MainThreadLookup {
        MainThreadLookup(locator: MainThreadLocator(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" })), store: store)
    }

    @Test func theMainChatOpensByItselfOnceTheServerIsBackAfterARestart() async {
        let server = FlakyMainServer(failuresLeft: 3)
        let lookup = lookup(server)
        var waits: [TimeInterval] = []
        await lookup.keepLooking { delay in waits.append(delay) }
        #expect(lookup.threadId == "thread-main")
        #expect(waits == [2, 4, 8])
        #expect(await server.calls == 4)
    }

    @Test func lookingStopsWhenTheScreenGoesAway() async {
        let server = FlakyMainServer(failuresLeft: Int.max)
        let lookup = lookup(server)
        await lookup.keepLooking { _ in throw CancellationError() }
        #expect(lookup.threadId == nil)
        #expect(await server.calls == 1)
    }

    @Test func aFoundMainChatIsNotLookedUpAgain() async {
        let server = FlakyMainServer(failuresLeft: 0)
        let lookup = lookup(server)
        await lookup.keepLooking { _ in }
        await lookup.keepLooking { _ in }
        #expect(lookup.threadId == "thread-main")
        #expect(await server.calls == 1)
    }

    @Test func theMainChatShowsAtOnceFromTheLastLaunchWhileTheServerIsDown() async {
        let store = MemoryLocalStore()
        await lookup(FlakyMainServer(failuresLeft: 0), store: store).keepLooking { _ in }
        let server = FlakyMainServer(failuresLeft: Int.max)
        let relaunched = lookup(server, store: store)
        #expect(relaunched.threadId == "thread-main")
        await relaunched.keepLooking { _ in throw CancellationError() }
        #expect(relaunched.threadId == "thread-main")
        #expect(await server.calls == 1)
    }

    @Test func aFirstLaunchWithNothingRememberedHasNoMainChatUntilTheServerAnswers() {
        #expect(lookup(FlakyMainServer(failuresLeft: 0)).threadId == nil)
    }
}
