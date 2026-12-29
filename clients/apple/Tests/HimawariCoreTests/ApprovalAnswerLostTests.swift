import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

private final class DroppingLine: HTTPExchange, @unchecked Sendable {
    private let lock = NSLock()
    private var failures: [URLError.Code]
    private var answers = 0
    private var timeouts: [TimeInterval] = []
    private var moved = 0

    init(_ failures: [URLError.Code]) { self.failures = failures }

    var seen: (answers: Int, timeouts: [TimeInterval], moved: Int) { lock.withLock { (answers, timeouts, moved) } }

    func withNewConnections() -> HTTPExchange {
        lock.withLock { moved += 1 }
        return self
    }

    func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
        throw HTTPExchangeError.streamingUnsupported
    }

    func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
        if request.url?.path.hasSuffix("approvals/challenge") == true {
            return HTTPExchangeResponse(status: 200, body: Data(#"{"challenge":"c-1"}"#.utf8))
        }
        let failure = lock.withLock { () -> URLError.Code? in
            answers += 1
            timeouts.append(request.timeoutInterval)
            return failures.isEmpty ? nil : failures.removeFirst()
        }
        if let failure { throw URLError(failure) }
        return HTTPExchangeResponse(status: 200, body: Data(#"{"payload":{}}"#.utf8))
    }
}

@Suite("An answer on a consent card survives a connection that went dead")
struct ApprovalAnswerLostTests {
    private func approval(faceID: Bool) throws -> PendingApproval {
        try JSONDecoder().decode(PendingApproval.self, from: Data("""
        {"approvalRequestId":"apr_1","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"medium",
         "recentAuthenticationRequired":\(faceID),"requestedAt":"2026-11-13T06:38:00.000Z","expiresAt":"2026-11-13T06:48:00.000Z","decidedAt":null,
         "display":{"displayTitle":"t","askedBecause":{"kind":"no_rule_allows"}},
         "intent":{"capabilityRef":"mail","operation":"mail.send","threadId":"thr_1","runId":"run_1","intentId":"code:write-file"}}
        """.utf8))
    }

    private func answer(over line: DroppingLine, faceID: Bool = false) async throws -> ApprovalResponse {
        let http = DeviceHTTPClient(exchange: line)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test")), deviceId: "dev_phone", deviceKey: try SoftwareKeySigner()))
        return try await DeviceAPI(http: http).respond(to: try approval(faceID: faceID), answer: .approved, confirm: try SoftwareKeySigner(), reason: "t")
    }

    @Test(arguments: [false, true]) func aLostAnswerIsSentAgainOnANewConnection(faceID: Bool) async throws {
        let line = DroppingLine([.timedOut, .networkConnectionLost])
        #expect(try await answer(over: line, faceID: faceID) == .recorded(status: "approved"))
        #expect(line.seen.answers == 3)
        #expect(line.seen.moved == 2)
        #expect(line.seen.timeouts.allSatisfy { $0 <= 15 })
    }

    @Test func itGivesUpAfterThreeTries() async throws {
        let line = DroppingLine([.timedOut, .timedOut, .timedOut, .timedOut])
        await #expect(throws: URLError.self) { try await answer(over: line) }
        #expect(line.seen.answers == 3)
    }

    @Test func withNoNetworkItSaysSoAtOnce() async throws {
        let line = DroppingLine([.notConnectedToInternet])
        await #expect(throws: URLError.self) { try await answer(over: line) }
        #expect(line.seen.answers == 1)
    }
}
