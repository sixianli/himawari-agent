import Foundation
import Testing
@testable import HimawariChat
@testable import HimawariCore

@MainActor
struct StepResultReadingTests {
    final class ResultsServer: HTTPExchange, @unchecked Sendable {
        struct Ask: Equatable {
            let itemIds: [String]
            let write: Bool
        }

        private let lock = NSLock()
        private var stored: Set<String>
        private let unwritable: Set<String>
        private var heard: [Ask] = []
        var asks: [Ask] { lock.withLock { heard } }

        init(stored: Set<String> = [], unwritable: Set<String> = []) {
            self.stored = stored
            self.unwritable = unwritable
        }

        func send(_ request: URLRequest) async throws -> HTTPExchangeResponse {
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            guard body?["type"] as? String == "thread.step_results",
                  let payload = body?["payload"] as? [String: Any],
                  let itemIds = payload["itemIds"] as? [String],
                  let write = payload["write"] as? Bool
            else { return HTTPExchangeResponse(status: 503, body: Data()) }
            let ready = lock.withLock { () -> [String] in
                heard.append(Ask(itemIds: itemIds, write: write))
                if write { stored.formUnion(Set(itemIds).subtracting(unwritable)) }
                return itemIds.filter(stored.contains)
            }
            let results: [[String: Any]] = ready.map { ["itemId": $0, "title": NSNull(), "result": "结果 \($0)"] }
            return HTTPExchangeResponse(status: 200, body: try JSONSerialization.data(withJSONObject: ["type": "thread.step_results_snapshot", "payload": ["runId": "run", "results": results, "generatedAt": "2026-12-28T00:00:00Z"]]))
        }

        func stream(_ request: URLRequest) async throws -> (status: Int, chunks: AsyncThrowingStream<String, Error>) {
            throw HTTPExchangeError.streamingUnsupported
        }
    }

    private func chat(_ server: ResultsServer, steps: [(id: String, phase: ExecutionPhase)]) throws -> ChatStore {
        let http = DeviceHTTPClient(exchange: server)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let chat = ChatStore(api: DeviceAPI(http: http), store: MemoryLocalStore(), heartbeatSeconds: { .infinity }, onSessionInvalid: {})
        chat.executions["run"] = records(steps)
        return chat
    }

    private func records(_ steps: [(id: String, phase: ExecutionPhase)]) -> [ExecutionRecord] {
        steps.enumerated().map { index, step in
            ExecutionRecord(id: "r\(index)", sequence: index + 1, itemId: step.id, kind: .tool, phase: step.phase, name: "device_action", occurredAt: Date(timeIntervalSince1970: 1_800_000_000))
        }
    }

    private func settled(_ chat: ChatStore) async throws {
        for _ in 0 ..< 500 where chat.writingSteps["run"]?.isEmpty == false {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(chat.writingSteps["run"]?.isEmpty == true)
    }

    @Test func whatWasWrittenBeforeIsShownAndOnlyTheMissingStepsAreWritten() async throws {
        let server = ResultsServer(stored: ["a"])
        let chat = try chat(server, steps: [("a", .completed), ("b", .failed), ("c", .started)])
        chat.readStepResults(ofRun: "run", in: "t", visit: StepResultVisit())
        try await settled(chat)
        #expect(server.asks == [.init(itemIds: ["a", "b"], write: false), .init(itemIds: ["b"], write: true)])
        #expect(chat.stepResults["run"]?["a"]?.result == "结果 a")
        #expect(chat.stepResults["run"]?["b"]?.result == "结果 b")
        #expect(chat.stepResults["run"]?["c"] == nil)
    }

    @Test func aStepThatCouldNotBeWrittenIsAskedForOncePerVisitAndAgainOnTheNextOne() async throws {
        let server = ResultsServer(unwritable: ["a"])
        let chat = try chat(server, steps: [("a", .completed)])
        let visit = StepResultVisit()
        chat.readStepResults(ofRun: "run", in: "t", visit: visit)
        try await settled(chat)
        chat.readStepResults(ofRun: "run", in: "t", visit: visit)
        try await settled(chat)
        #expect(server.asks.count { $0.write } == 1)
        #expect(chat.stepResults["run"]?["a"] == nil)
        chat.readStepResults(ofRun: "run", in: "t", visit: StepResultVisit())
        try await settled(chat)
        #expect(server.asks.count { $0.write } == 2)
    }

    @Test func aVisitThatJustEndedNeverMarksTheNextVisitAsSettled() async throws {
        let server = ResultsServer(unwritable: ["a"])
        let chat = try chat(server, steps: [("a", .completed)])
        for visit in 1 ... 300 {
            chat.readStepResults(ofRun: "run", in: "t", visit: StepResultVisit())
            while chat.writingSteps["run"]?.isEmpty == false { await Task.yield() }
            try #require(server.asks.count { $0.write } == visit)
        }
    }

    @Test func aLongRoundIsWrittenInSmallBatchesSoTheFirstStepsDoNotWaitForTheLast() async throws {
        let ids = (1 ... 20).map { "s\($0)" }
        let server = ResultsServer()
        let chat = try chat(server, steps: ids.map { ($0, .completed) })
        chat.readStepResults(ofRun: "run", in: "t", visit: StepResultVisit())
        try await settled(chat)
        #expect(server.asks.filter(\.write).map(\.itemIds.count).sorted() == [4, 8, 8])
        #expect(chat.stepResults["run"]?.count == 20)
    }

    @Test func aStepWithoutAResultSaysOnlyWhetherItWasDoneAndNeverNamesTheTool() throws {
        let steps = ProcessStep.all(in: records([("a", .completed), ("b", .failed), ("c", .stopped)]))
        let done = try #require(steps.first), failed = try #require(steps.dropFirst().first), stopped = try #require(steps.last)
        #expect(done.ending(nil) == L.text("tasks.step.done"))
        #expect(failed.ending(nil) == L.text("tasks.step.notDone"))
        #expect(stopped.ending(nil) == L.text("tasks.step.stopped"))
        #expect(failed.ending(StepResult(itemId: "b", result: "网站没回应")) == L.format("tasks.step.failedBecause", "网站没回应"))
        #expect(done.heading(nil) == L.text("tasks.step.unnamed"))
        #expect(done.heading(StepResult(itemId: "a", title: "看看手机能办哪些事", result: "")) == "看看手机能办哪些事")
        #expect(!steps.contains { $0.heading(nil).contains("device_action") || $0.ending(nil).contains("device_action") })
    }

    @Test func theHeadingOfARoundSaysHowManyStepsDidNotWork() {
        let steps = ProcessStep.all(in: records([("a", .completed), ("b", .failed)]))
        #expect(StepTally(steps).after("每一步") == L.format("tasks.round.tallyFailed", "每一步", 2, 1))
        #expect(StepTally([steps[0]]).after("每一步") == L.format("tasks.round.tally", "每一步", 1))
        #expect(StepTally([]).after("每一步") == "每一步")
    }
}
