import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

private let answerRef = "text:a1"
private let answer = "好的，我排好了。第一步先订票。"

@MainActor
struct AnswerHandoverTests {
    final class FinishedServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private let detail: Data
        private var textsAsked: CheckedContinuation<Void, Never>?
        private var textsAllowed: CheckedContinuation<Void, Never>?
        private var asked = false
        private var details = 0

        var detailsSent: Int {
            lock.withLock { details }
        }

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
                let body: [String: Any] = ["items": [answerRef: ["text": answer]]]
                return HTTPExchangeResponse(status: 200, body: try JSONSerialization.data(withJSONObject: body))
            }
            if path.hasSuffix("/threads/t") {
                lock.withLock { details += 1 }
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

    private func message(_ id: String, _ sequence: Int, role: String, ref: String, status: String = "committed") throws -> ThreadMessage {
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"\#(role)","contentRef":"\#(ref)","status":"\#(status)","committedAt":"2026-12-14T01:00:0\#(sequence)Z","runId":"r1"}"#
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
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    @Test func theAnswerBeingWrittenStaysUntilTheFinishedAnswerAndItsTextReplaceItInOneStep() async throws {
        let asked = try message("q1", 1, role: "owner", ref: "text:q1")
        let finished = try detail("completed", messages: [asked, try message("a1", 2, role: "agent", ref: answerRef)])
        let server = try FinishedServer(detail: finished)
        let chat = try chat(server)
        chat.texts["text:q1"] = "帮我排一下"
        chat.details["t"] = try detail("running", messages: [asked])
        chat.streaming["t"] = [try written(answer)]
        #expect(chat.showsStreaming(in: "t"))

        chat.details["t"] = try detail("completed", messages: [asked])
        #expect(chat.showsStreaming(in: "t"), "the answer being written disappeared as soon as its round ended, before the finished answer was in the chat")
        #expect(chat.streamingText(in: "t") == answer)

        let loading = Task { await chat.load("t") }
        await server.untilTextsAreAsked()
        #expect(chat.messages(in: "t").map(\.messageId) == ["q1"], "the finished answer joined the chat before its text arrived, so it showed as an empty bubble")
        #expect(chat.showsStreaming(in: "t"))
        server.sendTexts()
        #expect(await loading.value)

        #expect(chat.messages(in: "t").map(\.messageId) == ["q1", "a1"])
        #expect(chat.texts[answerRef] == answer)
        #expect(!chat.showsStreaming(in: "t"))
        #expect(chat.streaming["t"] == nil)
    }

    @Test(arguments: [("cancelled", "partial"), ("completed", "committed")])
    func aSecondLoadWhileTheAnswersTextIsOnItsWayDoesNotSwapTheWrittenAnswerForAnEmptyBubble(ended: String, kept: String) async throws {
        let asked = try message("q1", 1, role: "owner", ref: "text:q1")
        let server = try FinishedServer(detail: try detail(ended, messages: [asked, try message("a1", 2, role: "agent", ref: answerRef, status: kept)]))
        let chat = try chat(server)
        chat.texts["text:q1"] = "帮我排一下"
        chat.details["t"] = try detail("running", messages: [asked])
        chat.streaming["t"] = [try written(answer)]

        let first = Task { await chat.load("t") }
        await server.untilTextsAreAsked()
        let second = Task { await chat.load("t") }
        while server.detailsSent < 2 { try await Task.sleep(for: .milliseconds(1)) }
        try await Task.sleep(for: .milliseconds(300))

        #expect(chat.messages(in: "t").map(\.messageId) == ["q1"], "the stored answer joined the chat before its text arrived, so the answer on screen turned into an empty bubble and the chat jumped")
        #expect(chat.streamingText(in: "t") == answer, "the answer on screen was cleared before the stored answer could take its place")

        server.sendTexts()
        #expect(await first.value)
        #expect(await second.value)
        #expect(chat.messages(in: "t").map(\.messageId) == ["q1", "a1"])
        #expect(chat.texts[answerRef] == answer)
        #expect(chat.streaming["t"] == nil)
    }
}
