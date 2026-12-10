import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct AttachmentSendTests {
    final class HeldUploads: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var held: [CheckedContinuation<HTTPExchangeResponse, Never>] = []
        private var answers: [HTTPExchangeResponse]
        private(set) var uploads = 0

        init(answers: [HTTPExchangeResponse]) {
            self.answers = answers
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if path.hasSuffix("/config") {
                let limits = #"{"heartbeatSeconds":25,"connectionMaxSeconds":3600,"signatureToleranceSeconds":300,"limits":[],"streamConnections":2,"attachments":{"textCharacters":1000,"imageCharacters":100000,"perMessage":3,"messageCharacters":65536}}"#
                return HTTPExchangeResponse(status: 200, body: Data(limits.utf8))
            }
            if path.hasSuffix("/attachments") {
                return await withCheckedContinuation { continuation in
                    lock.withLock {
                        uploads += 1
                        held.append(continuation)
                    }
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

        func release() {
            let next = lock.withLock { () -> (CheckedContinuation<HTTPExchangeResponse, Never>, HTTPExchangeResponse)? in
                guard !held.isEmpty, !answers.isEmpty else { return nil }
                return (held.removeFirst(), answers.removeFirst())
            }
            if let (continuation, answer) = next { continuation.resume(returning: answer) }
        }
    }

    private func store(_ exchange: HeldUploads) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", access: nil, deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private let photo = ChatAttachment(id: "P1", name: "收据", content: .image(data: Data([9, 8, 7]), mimeType: "image/png"))

    @Test func aMessageWithAPhotoShowsInTheChatBeforeThePhotoHasUploaded() async throws {
        let exchange = HeldUploads(answers: [HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt"}"#.utf8))])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        let shown = chat.queuedMessages(in: "t")
        #expect(shown.map(\.id) == ["m-1"])
        #expect(shown.first?.state == .sending)
        #expect(MessageAttachments.shown(shown.first?.message.text ?? "").text == "报销这张")
        #expect(MessageAttachments.shown(shown.first?.message.text ?? "").attachments.map(\.ref) == ["local:P1"])
        #expect(await chat.attachmentImage("local:P1") == Data([9, 8, 7]))
        #expect(chat.isPreparing(in: "t"))
        exchange.release()
        try await sending.value
        #expect(!chat.isPreparing(in: "t"))
        #expect(chat.queuedMessages(in: "t").map(\.id) == ["m-1"])
        #expect(MessageAttachments.shown(chat.queuedMessages(in: "t").first?.message.text ?? "").attachments.map(\.ref) == ["payload:receipt"])
        #expect(await chat.attachmentImage("payload:receipt") == Data([9, 8, 7]))
    }

    @Test func aPhotoThatFailsToUploadStaysInTheChatWithRetryInsteadOfVanishing() async throws {
        let exchange = HeldUploads(answers: [
            HTTPExchangeResponse(status: 500, body: Data()),
            HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt"}"#.utf8)),
        ])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        exchange.release()
        try await sending.value
        #expect(chat.queuedMessages(in: "t").map(\.id) == ["m-1"])
        #expect(chat.queuedMessages(in: "t").first?.state == .failed)
        let retried = Task { await chat.retry("m-1") }
        await until { exchange.waiting() == 1 }
        #expect(chat.queuedMessages(in: "t").first?.state == .sending)
        exchange.release()
        await retried.value
        #expect(exchange.uploads == 2)
        #expect(MessageAttachments.shown(chat.queuedMessages(in: "t").first?.message.text ?? "").attachments.map(\.ref) == ["payload:receipt"])
    }

    @Test func stoppingAnUploadTakesTheMessageBackOutOfTheChat() async throws {
        let exchange = HeldUploads(answers: [HTTPExchangeResponse(status: 201, body: Data(#"{"ref":"payload:receipt"}"#.utf8))])
        let chat = try store(exchange)
        let sending = Task { try await chat.send("报销这张", attachments: [photo], requestId: "REQ", in: "t", messageId: "m-1") }
        await until { exchange.waiting() == 1 }
        chat.withdrawPreparing(in: "t")
        exchange.release()
        await #expect(throws: CancellationError.self) { try await sending.value }
        #expect(chat.queuedMessages(in: "t").isEmpty)
    }
}
