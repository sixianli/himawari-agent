import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct ComposerAnsweringTests {
    final class HeldMessages: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var held: [CheckedContinuation<HTTPExchangeResponse, Never>] = []

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if request.httpMethod == "POST", path.hasSuffix("/messages") {
                return await withCheckedContinuation { continuation in
                    lock.withLock { held.append(continuation) }
                }
            }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }

        func waiting() -> Int {
            lock.withLock { held.count }
        }

        func accept() {
            let next = lock.withLock { held.isEmpty ? nil : held.removeFirst() }
            let body = #"{"type":"thread.command_result","payload":{"threadRevision":2,"replayed":false}}"#
            next?.resume(returning: HTTPExchangeResponse(status: 200, body: Data(body.utf8)))
        }
    }

    private func store(_ exchange: HeldMessages) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private func primary(_ chat: ChatStore) -> ComposerButtons.Primary? {
        ComposerButtons(hasContent: false, answering: chat.isAnswering(in: "t")).primary
    }

    @Test func theRightButtonStaysStopFromSendUntilTheRunAppears() async throws {
        let exchange = HeldMessages()
        let chat = try store(exchange)
        #expect(primary(chat) == nil)
        let sending = Task { await chat.send("明天去镰仓", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        #expect(primary(chat) == .stop)
        exchange.accept()
        await sending.value
        #expect(chat.acceptedMessages(in: "t").map(\.messageId) == ["m-1"])
        #expect(chat.workingRun(in: "t") == nil)
        #expect(primary(chat) == .stop)
    }
}
