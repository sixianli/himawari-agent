import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct RoundStepsRefreshTests {
    final class StepsServer: HTTPExchange, @unchecked Sendable {
        private let lock = NSLock()
        var toolDone = false
        private(set) var reads = 0

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            guard request.url?.path.hasSuffix("/execution") == true else { return HTTPExchangeResponse(status: 503, body: Data()) }
            let after = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "after" }?.value.flatMap(Int.init) ?? 0
            let finished = lock.withLock { () -> Bool in
                reads += 1
                return toolDone
            }
            var records: [[String: Any]] = [Self.record("m1", 1, kind: "status", phase: "updated", name: "memory.query")]
            if finished {
                records.append(Self.record("t1", 2, kind: "tool", phase: "started", name: "export_data"))
                records.append(Self.record("t2", 3, kind: "tool", phase: "completed", name: "export_data"))
            }
            let page: [String: Any] = ["records": records.filter { ($0["sequence"] as? Int ?? 0) > after }, "nextSequence": NSNull()]
            return HTTPExchangeResponse(status: 200, body: try JSONSerialization.data(withJSONObject: ["type": "thread.execution_snapshot", "payload": page]))
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }

        static func record(_ id: String, _ sequence: Int, kind: String, phase: String, name: String) -> [String: Any] {
            ["id": id, "sequence": sequence, "itemId": kind == "tool" ? "tool:1" : id, "kind": kind, "phase": phase, "name": name, "text": "", "input": "{}", "output": "", "activity": "", "activityIcon": "", "occurredAt": "2026-12-08T02:22:5\(sequence).000Z"]
        }
    }

    private func detail(_ status: String) throws -> ThreadDetail {
        let json = #"{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":3,"createdAt":"2026-12-08T00:00:00Z","updatedAt":"2026-12-08T00:00:00Z"}"#
        let thread = try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
        return ThreadDetail(thread: thread, messages: [], runs: [ThreadRunSummary(runId: "run:option:a", revision: status == "running" ? 1 : 2, status: status)], nextSequence: nil)
    }

    @Test func aRoundWhoseStepsWereReadMidwayShowsItsToolOnceItHasEndedEvenWithoutAnyLiveUpdate() async throws {
        let server = StepsServer()
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let chat = ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        chat.details["t"] = try detail("running")
        await chat.showExecution("run:option:a", in: "t")
        #expect(ProcessLine.steps(from: chat.executions["run:option:a"] ?? []).isEmpty)
        server.toolDone = true
        chat.details["t"] = try detail("completed")
        await chat.showExecution("run:option:a", in: "t")
        #expect(ProcessLine.steps(from: chat.executions["run:option:a"] ?? []).map(\.title) == ["export_data"])
        let reads = server.reads
        await chat.showExecution("run:option:a", in: "t")
        #expect(server.reads == reads)
    }

    @Test func aRoundThatEndsSaysSoOnceSoCardsItLeftBehindAreLookedUp() async throws {
        let chat = ChatStore(api: DeviceAPI(http: DeviceHTTPClient(exchange: StepsServer())), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        var ended = 0
        chat.onRunEnded = { ended += 1 }
        await chat.take(try detail("completed"), in: "seen-ended", acceptedBefore: []) { _ in }
        #expect(ended == 0)
        await chat.take(try detail("running"), in: "t", acceptedBefore: []) { _ in }
        #expect(ended == 0)
        await chat.take(try detail("completed"), in: "t", acceptedBefore: []) { _ in }
        #expect(ended == 1)
        await chat.take(try detail("completed"), in: "t", acceptedBefore: []) { _ in }
        #expect(ended == 1)
    }

    @Test func aCardLeftBehindStandsRightUnderTheAnswerOfTheRoundThatEnded() {
        let placed = ChatRow.placingApprovals(in: [.process(runId: "run:a", line: .answering, failed: false, since: nil, resendable: false), .process(runId: "run:b", line: .answering, failed: false, since: nil, resendable: false)], runs: ["run:a"])
        #expect(placed.map(\.id) == [ChatRow.process(runId: "run:a", line: .answering, failed: false, since: nil, resendable: false).id, ChatRow.approvals(runId: "run:a").id, ChatRow.process(runId: "run:b", line: .answering, failed: false, since: nil, resendable: false).id])
    }
}
