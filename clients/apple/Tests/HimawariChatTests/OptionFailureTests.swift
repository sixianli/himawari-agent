import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct OptionFailureTests {
    final class OneThread: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        private var latest: String?
        private var reads = 0

        init(_ messages: String) {
            latest = messages
        }

        var readCount: Int { lock.withLock { reads } }
        func becomes(_ messages: String?) { lock.withLock { latest = messages } }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            guard request.url?.path.hasSuffix("/threads/t") == true else { return HTTPExchangeResponse(status: 503, body: Data()) }
            let messages = lock.withLock { () -> String? in
                reads += 1
                return latest
            }
            guard let messages else { throw URLError(.notConnectedToInternet) }
            return HTTPExchangeResponse(status: 200, body: Data(#"{"type":"thread.detail_snapshot","payload":{"thread":{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":2,"createdAt":"2026-12-22T00:00:00Z","updatedAt":"2026-12-22T00:00:00Z"},"messages":[\#(messages)],"runs":[],"nextSequence":null}}"#.utf8))
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    private struct Refused: Error {}

    private func answer(_ state: String = "open") -> String {
        #"{"messageId":"a","sequence":1,"role":"agent","contentRef":"c1","status":"committed","committedAt":"2026-12-22T01:00:00Z","options":{"setId":"s","items":[{"optionId":"o1","label":"回复 田中","reason":null,"action":{"tool":"mail.reply","summary":"给田中回邮件"},"state":"\#(state)"},{"optionId":"o2","label":"先记着","reason":null,"action":null,"state":"open"},{"optionId":"launch:delete_chats","label":"看看会删掉什么","reason":null,"action":null,"launch":"delete_chats","state":"open"}]}}"#
    }

    private func said(_ chosen: String = "null") -> String {
        #"{"messageId":"b","sequence":2,"role":"owner","contentRef":"c2","status":"committed","committedAt":"2026-12-22T01:01:00Z","chosenFrom":\#(chosen)}"#
    }

    private func opened(_ server: OneThread) async throws -> (ChatStore, [MessageOptions.Item]) {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let chat = ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        #expect(await chat.load("t"))
        return (chat, try #require(chat.message("a", in: "t")?.options?.items))
    }

    @Test func aChoiceThatNeverArrivedSaysSoAndCanBeTappedAgain() async throws {
        let server = OneThread(answer())
        let (chat, items) = try await opened(server)
        #expect(await chat.whyNotChosen(Refused(), item: items[0], of: "a", in: "t") == .failed)
        server.becomes(nil)
        #expect(await chat.whyNotChosen(URLError(.notConnectedToInternet), item: items[1], of: "a", in: "t") == .unreachable)
        #expect(chat.message("a", in: "t")?.options?.items.map(\.isOpen) == [true, true, true])
    }

    @Test func aChoiceThatArrivedThoughItsAnswerWasLostIsNoFailure() async throws {
        let server = OneThread(answer())
        let (chat, items) = try await opened(server)
        server.becomes([answer("chosen"), said()].joined(separator: ","))
        #expect(await chat.whyNotChosen(URLError(.timedOut), item: items[0], of: "a", in: "t") == nil)
        server.becomes([answer("stale"), said(#"{"setId":"s","optionId":"o2"}"#)].joined(separator: ","))
        #expect(await chat.whyNotChosen(URLError(.timedOut), item: items[1], of: "a", in: "t") == nil)
    }

    @Test func aChoiceThatWentOutOfDateSaysThatInsteadOfTryAgain() async throws {
        let server = OneThread(answer())
        let (chat, items) = try await opened(server)
        server.becomes(answer("stale"))
        #expect(await chat.whyNotChosen(Refused(), item: items[0], of: "a", in: "t") == .outdated)
        server.becomes([answer(), said()].joined(separator: ","))
        #expect(await chat.whyNotChosen(Refused(), item: items[1], of: "a", in: "t") == .outdated)
    }

    @Test func turningDownFaceIDIsNotAFailureAndReadsNothing() async throws {
        let server = OneThread(answer())
        let (chat, items) = try await opened(server)
        let before = server.readCount
        let declined = NSError(domain: "com.apple.LocalAuthentication", code: -2)
        #expect(await chat.whyNotChosen(declined, item: items[0], of: "a", in: "t") == .turnedDown)
        #expect(OptionProblem(NSError(domain: "x", code: 1, userInfo: [NSUnderlyingErrorKey: declined])) == .turnedDown)
        #expect(OptionProblem(NSError(domain: "com.apple.LocalAuthentication", code: -1)) == .failed)
        #expect(await chat.whyNotChosen(Refused(), item: items[2], of: "a", in: "t") == .failed)
        #expect(server.readCount == before)
    }
}
