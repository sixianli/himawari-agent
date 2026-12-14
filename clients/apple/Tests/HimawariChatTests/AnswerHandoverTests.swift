import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct AnswerHandoverTests {
    final class FinishedServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private let detail: Data
        private var textsAsked: CheckedContinuation<Void, Never>?
        private var textsAllowed: CheckedContinuation<Void, Never>?
        private var asked = false

        init(detail: ThreadDetail) throws {
            let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(detail))
            self.detail = try JSONSerialization.data(withJSONObject: ["type": "thread.snapshot", "payload": payload])
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if path.hasSuffix("/payloads/text") {
                await withCheckedContinuation { allowed in
                    lock.withLock {
                        asked = true
                        textsAllowed = allowed
                        textsAsked?.resume()
                        textsAsked = nil
                    }
                }
                let body: [String: Any] = ["items": [AnswerHandoverTests.answerRef: ["text": AnswerHandoverTests.answer]]]
                return HTTPExchangeResponse(status: 200, body: try JSONSerialization.data(withJSONObject: body))
            }
            if path.hasSuffix("/threads/t") {
                return HTTPExchangeResponse(status: 200, body: detail)
            }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }

        func untilTextsAreAsked() async {
            await withCheckedContinuation { waiting in
                let already = lock.withLock { () -> Bool in
                    if asked { return true }
                    textsAsked = waiting
                    return false
                }
                if already { waiting.resume() }
            }
        }

        func sendTexts() {
            lock.withLock {
                textsAllowed?.resume()
                textsAllowed = nil
            }
        }
    }

    static let answerRef = "text:a1"
    static let answer = "好的，我排好了。第一步先订票。"

    private func message(_ id: String, _ sequence: Int, role: String, ref: String) throws -> ThreadMessage {
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"\#(role)","contentRef":"\#(ref)","status":"committed","committedAt":"2026-12-14T01:00:0\#(sequence)Z","runId":"r1"}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private func detail(_ status: String, messages: [ThreadMessage]) throws -> ThreadDetail {
        let json = #"{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":2,"createdAt":"2026-12-14T00:00:00Z","updatedAt":"2026-12-14T00:00:00Z"}"#
        let thread = try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
        return ThreadDetail(thread: thread, messages: messages, runs: [ThreadRunSummary(runId: "r1", revision: status == "running" ? 1 : 2, status: status)], nextSequence: nil)
    }

    private func written(_ text: String) throws -> StreamingReply {
        var reply = StreamingReply(runId: "r1")
        let json = #"{"threadId":"t","runId":"r1","itemId":"answer","offset":0,"text":"\#(text)"}"#
        reply.apply(try JSONDecoder().decode(ExecutionText.self, from: Data(json.utf8)))
        return reply
    }

    private func chat(_ server: FinishedServer) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", access: nil, deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    @Test func theAnswerBeingWrittenStaysUntilTheFinishedAnswerAndItsTextReplaceItInOneStep() async throws {
        let asked = try message("q1", 1, role: "owner", ref: "text:q1")
        let finished = try detail("completed", messages: [asked, try message("a1", 2, role: "agent", ref: Self.answerRef)])
        let server = try FinishedServer(detail: finished)
        let chat = try chat(server)
        chat.texts["text:q1"] = "帮我排一下"
        chat.details["t"] = try detail("running", messages: [asked])
        chat.streaming["t"] = try written(Self.answer)
        #expect(chat.showsStreaming(in: "t"))

        chat.details["t"] = try detail("completed", messages: [asked])
        #expect(chat.showsStreaming(in: "t"), "the answer being written disappeared as soon as its round ended, before the finished answer was in the chat")
        #expect(chat.streamingText(in: "t") == Self.answer)

        let loading = Task { await chat.load("t") }
        await server.untilTextsAreAsked()
        #expect(chat.messages(in: "t").map(\.messageId) == ["q1"], "the finished answer joined the chat before its text arrived, so it showed as an empty bubble")
        #expect(chat.showsStreaming(in: "t"))
        server.sendTexts()
        #expect(await loading.value)

        #expect(chat.messages(in: "t").map(\.messageId) == ["q1", "a1"])
        #expect(chat.texts[Self.answerRef] == Self.answer)
        #expect(!chat.showsStreaming(in: "t"))
        #expect(chat.streaming["t"] == nil)
    }
}
