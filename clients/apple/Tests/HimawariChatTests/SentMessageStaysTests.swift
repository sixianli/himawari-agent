import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct SentMessageStaysTests {
    nonisolated static let deviceId = "dev_AAAAAAAAAAAAAAAAAAAAAA"
    nonisolated static let sentId = "sent-000000000001"
    nonisolated static let listedId = "message:955d2ab6b9895e88758fbb8e84e3d12563186b91"

    final class RealIdsServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var stored = false
        private var answersThePost = true
        private var waitingPost: CheckedContinuation<Void, Never>?
        private var textRequests = 0

        var askedForTexts: Int { lock.withLock { textRequests } }
        var hasStored: Bool { lock.withLock { stored } }
        func holdThePostAnswer() { lock.withLock { answersThePost = false } }
        func answerThePost() {
            let waiting = lock.withLock { () -> CheckedContinuation<Void, Never>? in
                answersThePost = true
                defer { waitingPost = nil }
                return waitingPost
            }
            waiting?.resume()
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if path.hasSuffix("/messages") {
                await withCheckedContinuation { waiting in
                    let answersNow = lock.withLock { () -> Bool in
                        stored = true
                        if !answersThePost { waitingPost = waiting }
                        return answersThePost
                    }
                    if answersNow { waiting.resume() }
                }
                return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.command_result","payload":{"threadId":"t","threadRevision":2,"replayed":false}}"#.utf8))
            }
            if path.hasSuffix("/threads/t") {
                let message = hasStored ? #"{"messageId":"\#(SentMessageStaysTests.listedId)","sequence":1,"role":"owner","contentRef":"payload:sent","status":"committed","committedAt":"2026-12-23T01:00:00Z"}"# : ""
                return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.detail_snapshot","payload":{"thread":{"threadId":"t","revision":2,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":1,"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"},"messages":[\#(message)],"runs":[],"nextSequence":null}}"#.utf8))
            }
            if path.hasSuffix("/threads") {
                return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.list_snapshot","payload":{"threads":[],"nextCursor":null}}"#.utf8))
            }
            if path.hasSuffix("/payloads/text") { lock.withLock { textRequests += 1 } }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    private func chat(_ server: RealIdsServer) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: Self.deviceId, deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    private func words(_ chat: ChatStore) -> [String?] {
        chat.messages(in: "t").map { chat.texts[$0.contentRef] }
    }

    private func rows(_ chat: ChatStore) -> [String] {
        chat.rowPage(in: "t", approvals: ApprovalCards(), limit: 20).rows.map(\.id).filter { $0.hasPrefix("message:") }
    }

    @Test func aSentMessageKeepsItsWordsWhenTheServerListsItUnderItsOwnId() async throws {
        let server = RealIdsServer()
        let chat = try chat(server)
        await chat.send("看看这张图", in: "t", messageId: Self.sentId)
        #expect(chat.messages(in: "t").map(\.messageId) == [Self.listedId])
        #expect(words(chat) == ["看看这张图"], "the message went blank until its words were read back from the server")
        #expect(server.askedForTexts == 0, "the words the phone just sent were downloaded again")
    }

    @Test func aMessageListedBeforeItsAnswerArrivesIsShownOnceInTheSameRow() async throws {
        let server = RealIdsServer()
        let chat = try chat(server)
        chat.start()
        defer { chat.stop() }
        #expect(await chat.load("t"))
        server.holdThePostAnswer()
        let sending = Task { await chat.send("看看这张图", in: "t", messageId: Self.sentId) }
        await until { server.hasStored && !chat.queuedMessages(in: "t").isEmpty }
        let waiting = rows(chat)
        #expect(waiting.count == 1)
        #expect(await chat.load("t"))
        #expect(rows(chat) == waiting, "the message was drawn again as another row once the server listed it")
        #expect(words(chat) == ["看看这张图"])
        server.answerThePost()
        await sending.value
        #expect(rows(chat) == waiting)
    }

    @Test func theMessageIsInTheListTheMomentItIsSentAndStaysOneRow() async throws {
        let server = RealIdsServer()
        let chat = try chat(server)
        chat.show("看看这张图", in: "t", messageId: Self.sentId)
        let shown = rows(chat)
        #expect(shown.count == 1, "the message waits for work in the background before it is on screen")
        #expect(chat.queuedMessages(in: "t").map(\.message.text) == ["看看这张图"])
        await chat.send("看看这张图", in: "t", messageId: Self.sentId)
        #expect(rows(chat) == shown)
        #expect(chat.queuedMessages(in: "t").isEmpty)
    }

    @Test func aPhotoIsInTheListTheMomentItIsSent() throws {
        let chat = try chat(RealIdsServer())
        let photo = ChatAttachment(id: "p1", name: "photo", content: .image(data: Data([1, 2, 3]), mimeType: "image/jpeg"))
        chat.show("看看", attachments: [photo], requestId: "r1", in: "t", messageId: Self.sentId)
        #expect(rows(chat).count == 1)
        #expect(chat.isPreparing(in: "t"))
    }

    @Test func aMessageThrownAwayLeavesTheList() async throws {
        let chat = try chat(RealIdsServer())
        chat.show("算了", in: "t", messageId: Self.sentId)
        await chat.discard(Self.sentId)
        #expect(rows(chat).isEmpty)
        #expect(!chat.isAnswering(in: "t"))
    }
}
