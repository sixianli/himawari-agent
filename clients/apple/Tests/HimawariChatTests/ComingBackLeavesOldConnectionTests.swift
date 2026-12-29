import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct ComingBackLeavesOldConnectionTests {
    private struct UnreachableServer: HTTPExchange {
        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            throw URLError(.timedOut)
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw URLError(.timedOut)
        }
    }

    @Test func whateverIsAskedRightAfterComingBackNoLongerUsesTheOldConnection() {
        let http = DeviceHTTPClient(exchange: UnreachableServer())
        let chat = ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        let before = http.connectionRound
        chat.reconnect()
        #expect(http.connectionRound == before + 1)
    }
}
