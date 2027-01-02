import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct SharedShowsAtOnceTests {
    nonisolated static let deviceId = "dev_AAAAAAAAAAAAAAAAAAAAAA"
    nonisolated static let shareId = "AAAAAAAAAAAAAAAAAAAAAAAA"
    nonisolated static let listedId = OutgoingMessage.serverId(for: HandoverWaiting.messageId(ofShare: shareId), sentFrom: deviceId)
    nonisolated static let picture = Data([1, 2, 3])

    final class SharesServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var stored = false
        private let text: String
        private var asked: [String] = []

        init(text: String) { self.text = text }

        var requests: [String] { lock.withLock { asked } }
        func store() { lock.withLock { stored = true } }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            let listed = lock.withLock { () -> Bool in
                asked.append(path)
                return stored
            }
            if path.hasSuffix("/threads/t") {
                let message = listed ? #"{"messageId":"\#(SharedShowsAtOnceTests.listedId)","sequence":1,"role":"owner","contentRef":"payload:sent","status":"committed","committedAt":"2026-12-23T01:00:00Z"}"# : ""
                return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.detail_snapshot","payload":{"thread":{"threadId":"t","revision":2,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":1,"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"},"messages":[\#(message)],"runs":[],"nextSequence":null}}"#.utf8))
            }
            if path.hasSuffix("/payloads/text") {
                let body = try JSONSerialization.data(withJSONObject: ["items": ["payload:sent": ["text": text]]])
                return HTTPExchangeResponse(status: 200, body: body)
            }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    private func chat(_ server: SharesServer) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: Self.deviceId, deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func share(_ text: String, files: Bool = true, delivered: Bool = false) -> HandoverWaiting {
        HandoverWaiting(id: Self.shareId, sharedAt: Date(timeIntervalSince1970: 1_800_000_000), text: text, pictureRefs: files ? [0: "local:\(Self.shareId)-0"] : [:], hasFiles: files, delivered: delivered)
    }

    private let sharedText = "看看\n\n<file name=\"shot.png\" ref=\"local:AAAAAAAAAAAAAAAAAAAAAAAA-0\" bytes=\"3\" kind=\"image\"/>"
    private let storedText = "看看\n\n<file name=\"shot.png\" ref=\"payload:picture\" bytes=\"3\" kind=\"image\" original=\"payload:whole\"/>"

    private func rows(_ chat: ChatStore) -> [String] {
        chat.rowPage(in: "t", approvals: ApprovalCards(), limit: 20).rows.map(\.id).filter { $0.hasPrefix("message:") }
    }

    private func show(_ shares: [HandoverWaiting], in chat: ChatStore) async {
        await chat.showHandedOver(shares, in: "t") { share in share.hasFiles ? ["local:\(share.id)-0": Self.picture] : [:] }
    }

    @Test("[I-270103-hctg] a shared picture is in the chat without asking the server, as still being sent") func aSharedPictureIsInTheChatWithoutAskingTheServer() async throws {
        let server = SharesServer(text: storedText)
        let chat = try chat(server)
        await show([share(sharedText)], in: chat)
        #expect(server.requests.isEmpty)
        #expect(rows(chat).count == 1)
        #expect(chat.queuedMessages(in: "t").map(\.state) == [.sending])
        #expect(chat.queuedMessages(in: "t").map(\.message.text) == [sharedText])
        #expect(await chat.attachmentImage("local:\(Self.shareId)-0") == Self.picture)
        #expect(!chat.awaitsReply(in: "t"))
        #expect(chat.queuedMessages(in: "other").isEmpty)
    }

    @Test func theSharedMessageStaysOneRowWithItsPictureWhenTheServerListsIt() async throws {
        let server = SharesServer(text: storedText)
        let chat = try chat(server)
        var gone: [Set<String>] = []
        chat.onHandedOverListed = { gone.append($0) }
        await show([share(sharedText)], in: chat)
        let shown = rows(chat)
        server.store()
        await show([share(sharedText, delivered: true)], in: chat)
        #expect(rows(chat) == shown)
        #expect(chat.queuedMessages(in: "t").isEmpty && chat.acceptedMessages(in: "t").isEmpty)
        #expect(chat.messages(in: "t").map { chat.texts[$0.contentRef] } == [storedText])
        #expect(gone == [[Self.shareId]])
        let asked = server.requests
        #expect(await chat.attachmentImage("payload:picture") == Self.picture)
        #expect(server.requests == asked, "the picture this phone just shared was downloaded again")
        await show([share(sharedText, delivered: true)], in: chat)
        #expect(rows(chat) == shown)
        #expect(gone.count == 2)
    }

    @Test func aDeliveredShareWaitsForItsAnswerUntilTheServerListsIt() async throws {
        let server = SharesServer(text: storedText)
        let chat = try chat(server)
        await show([share(sharedText, delivered: true)], in: chat)
        #expect(rows(chat).count == 1)
        #expect(chat.awaitsReply(in: "t"))
        #expect(chat.queuedMessages(in: "t").isEmpty)
    }

    @Test func aSharedLinkKeepsItsWordsWithoutReadingThemBack() async throws {
        let server = SharesServer(text: "never read")
        let chat = try chat(server)
        await show([share("https://x.com/a/status/1", files: false)], in: chat)
        server.store()
        #expect(await chat.load("t"))
        #expect(chat.messages(in: "t").map { chat.texts[$0.contentRef] } == ["https://x.com/a/status/1"])
        #expect(!server.requests.contains { $0.hasSuffix("/payloads/text") })
        #expect(rows(chat).count == 1)
    }

    @Test func aRefusedShareLeavesTheChatAndAnotherTryIsAskedForOnlyOfTheShare() async throws {
        let chat = try chat(SharesServer(text: storedText))
        var asked = 0
        chat.onSendHandedOver = { asked += 1 }
        chat.offlineShown = true
        await show([share(sharedText)], in: chat)
        #expect(chat.queuedMessages(in: "t").map(\.state) == [.waiting])
        await chat.retry(HandoverWaiting.messageId(ofShare: Self.shareId))
        #expect(asked == 1)
        await show([], in: chat)
        #expect(rows(chat).isEmpty)
    }
}
