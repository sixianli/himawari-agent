import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct OnlineComputerReadTests {
    final class ComputerServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [HTTPExchangeResponse]

        init(_ answers: [HTTPExchangeResponse]) {
            self.answers = answers
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            lock.withLock { answers.isEmpty ? HTTPExchangeResponse(status: 503, body: Data()) : answers.removeFirst() }
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    @Test func aComputerThatCouldNotBeReadSaysSoUntilItIsRead() async throws {
        let body = #"{"schemaVersion":"thread.v3","kind":"snapshot","type":"thread.online_computer_snapshot","messageId":"m","payload":{"subthreadId":"sub-a","generatedAt":"2026-11-25T12:00:00.000Z","computer":{"putAway":true,"onlyTheseSites":[],"files":[],"traffic":{"sites":[],"blocked":[],"more":false},"back":[],"left":[]}}}"#
        let server = ComputerServer([HTTPExchangeResponse(status: 500, body: Data()), HTTPExchangeResponse(status: 200, body: Data(body.utf8))])
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let chat = ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        #expect(chat.unreadableOnlineComputers.isEmpty)
        await chat.loadOnlineComputer("sub-a")
        #expect(chat.unreadableOnlineComputers == ["sub-a"])
        await chat.loadOnlineComputer("sub-a")
        #expect(chat.unreadableOnlineComputers.isEmpty)
        #expect(chat.onlineComputers["sub-a"]?.putAway == true)
    }
}
