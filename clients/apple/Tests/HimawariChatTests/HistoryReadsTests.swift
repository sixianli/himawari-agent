import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct HistoryReadsTests {
    final class LongHistory: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var count: Int
        private var revision = 1
        private var removal = 0
        private var gone: Set<Int> = []
        private var asked: [String] = []
        private var heldHistory: [CheckedContinuation<Void, Never>] = []
        private var holdsHistory = false

        init(messages: Int) {
            count = messages
        }

        var requests: [String] { lock.withLock { asked } }
        var posts: Int { requests.filter { $0 == "POST messages" }.count }
        var starts: [Int] { requests.compactMap { $0.hasPrefix("history ") ? Int($0.dropFirst(8)) : nil } }

        func delete(_ sequences: Set<Int>) { lock.withLock { change(gone.union(sequences)) } }
        func putBack() { lock.withLock { change([]) } }
        private func change(_ left: Set<Int>) {
            gone = left
            revision += 1
            removal = revision
        }

        func forget() { lock.withLock { asked = [] } }
        func holdHistory() { lock.withLock { holdsHistory = true } }
        func waitingForHistory() -> Int { lock.withLock { heldHistory.count } }
        func releaseHistory() {
            let waiting = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
                holdsHistory = false
                defer { heldHistory = [] }
                return heldHistory
            }
            waiting.forEach { $0.resume() }
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let path = request.url?.path ?? ""
            if path.hasSuffix("/messages") {
                let body = lock.withLock { () -> String in
                    asked.append("POST messages")
                    count += 1
                    revision += 1
                    return #"{"type":"thread.command_result","payload":{"threadId":"t","threadRevision":\#(revision),"replayed":false}}"#
                }
                return HTTPExchangeResponse(status: 200, body: Data(body.utf8))
            }
            if path.hasSuffix("/threads/t") {
                let after = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "after" }?.value.flatMap(Int.init) ?? 0
                let page = lock.withLock { () -> String in
                    asked.append("history \(after)")
                    return self.page(after: after)
                }
                await withCheckedContinuation { waiting in
                    let waits = lock.withLock { () -> Bool in
                        if holdsHistory { heldHistory.append(waiting) }
                        return holdsHistory
                    }
                    if !waits { waiting.resume() }
                }
                return HTTPExchangeResponse(status: 200, body: Data(page.utf8))
            }
            if path.hasSuffix("/threads") {
                return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.list_snapshot","payload":{"threads":[],"nextCursor":null}}"#.utf8))
            }
            return HTTPExchangeResponse(status: 503, body: Data())
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }

        private func page(after: Int) -> String {
            let last = min(count, after + 200)
            let messages = after >= last ? "" : ((after + 1)...last).filter { !gone.contains($0) }.map {
                #"{"messageId":"m\#($0)","sequence":\#($0),"role":"owner","contentRef":"c\#($0)","status":"committed","committedAt":"2026-12-22T01:00:00Z"}"#
            }.joined(separator: ",")
            return #"{"type":"thread.detail_snapshot","payload":{"thread":{"threadId":"t","revision":\#(revision),"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":\#(count),"removalRevision":\#(removal),"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"},"messages":[\#(messages)],"runs":[],"nextSequence":\#(last < count ? String(last) : "null")}}"#
        }
    }

    private func chat(_ server: LongHistory) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        return ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
    }

    private func until(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() {
            try? await Task.sleep(for: .milliseconds(5))
        }
    }

    @Test func theNextMessageLeavesWhileTheHistoryIsStillLoading() async throws {
        let server = LongHistory(messages: 460)
        let chat = try chat(server)
        #expect(await chat.load("t"))
        server.forget()
        server.holdHistory()
        let first = Task { await chat.send("一", in: "t", messageId: "sent-1") }
        await until { server.waitingForHistory() == 1 }
        let second = Task { await chat.send("二", in: "t", messageId: "sent-2") }
        await until { chat.acceptedMessages(in: "t").count == 2 }
        #expect(server.posts == 2, "the second message waited for the history the first one asked for")
        #expect(chat.acceptedMessages(in: "t").map(\.messageId) == ["sent-1", "sent-2"])
        server.releaseHistory()
        await first.value
        await second.value
        await until { chat.messages(in: "t").count == 462 }
        #expect(chat.messages(in: "t").count == 462)
        #expect(chat.acceptedMessages(in: "t").isEmpty)
    }

    @Test func aSentMessageReadsOnlyTheEndOfALongHistory() async throws {
        let server = LongHistory(messages: 460)
        let chat = try chat(server)
        #expect(await chat.load("t"))
        #expect(server.starts == [0, 200, 400])
        server.forget()
        await chat.send("一", in: "t", messageId: "sent-1")
        #expect(server.starts == [420])
        #expect(chat.messages(in: "t").map(\.sequence) == Array(1...461))
    }

    @Test func openingTheAppShowsWhatIsNewBeforeRereadingTheWholeHistory() async throws {
        let server = LongHistory(messages: 460)
        let chat = try chat(server)
        #expect(await chat.load("t"))
        let reopened = try self.chat(server)
        reopened.details["t"] = chat.details["t"]
        server.forget()
        #expect(await reopened.load("t"))
        #expect(server.starts == [420, 0, 200, 400])
        server.forget()
        #expect(await reopened.load("t"))
        #expect(server.starts == [420])
    }

    @Test func aRoundDeletedFarBackLeavesThePhoneAndComesBackWhenPutBack() async throws {
        let server = LongHistory(messages: 460)
        let chat = try chat(server)
        #expect(await chat.load("t"))
        chat.texts["c11"] = "删掉的那句"
        server.delete([11, 12])
        server.forget()
        #expect(await chat.load("t"))
        #expect(server.starts == [420, 0, 200, 400])
        #expect(chat.messages(in: "t").map(\.sequence) == Array(1...460).filter { $0 != 11 && $0 != 12 })
        #expect(chat.texts["c11"] == nil)
        server.forget()
        #expect(await chat.load("t"))
        #expect(server.starts == [420], "the whole history is read again although nothing was deleted since")
        server.putBack()
        #expect(await chat.load("t"))
        #expect(chat.messages(in: "t").map(\.sequence) == Array(1...460))
    }

    @Test func messagesMissedWhileAwayAreReadToTheEndFromTheLastOneHeld() async throws {
        let server = LongHistory(messages: 700)
        let chat = try chat(server)
        #expect(await chat.load("t"))
        let whole = try #require(chat.details["t"])
        chat.details["t"] = ThreadDetail(thread: whole.thread, messages: Array(whole.messages.prefix(300)), runs: [], nextSequence: nil)
        server.forget()
        #expect(await chat.load("t"))
        #expect(server.starts == [260, 460, 660])
        #expect(chat.messages(in: "t").map(\.sequence) == Array(1...700))
    }
}
