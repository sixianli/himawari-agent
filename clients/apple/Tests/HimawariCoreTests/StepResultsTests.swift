import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import HimawariCore

@Suite struct StepResultsTests {
    private func step(_ id: String, _ phase: ExecutionPhase) -> ProcessStep {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        return ProcessStep(id: id, title: id, icon: .point, phase: phase, startedAt: at, endedAt: at)
    }

    @Test func onlyStepsThatReallyFailedAreCountedAsNotDone() {
        let tally = StepTally([step("a", .completed), step("b", .failed), step("c", .unavailable), step("d", .stopped), step("e", .started)])
        #expect(tally.total == 5)
        #expect(tally.failed == 2)
        #expect(StepTally([step("a", .completed)]).failed == 0)
    }

    @Test func aStepThatIsStillGoingOrWasStoppedHasNoResultToWrite() {
        let phases: [ExecutionPhase] = [.started, .updated, .waiting, .stopped, .unrecognized, .completed, .failed, .unavailable]
        #expect(phases.filter { step("a", $0).canHaveResult } == [.completed, .failed, .unavailable])
    }

    @Test func theResultsOfARoundAreAskedForInTheReadersLanguageAndDecoded() async throws {
        let answer = #"{"type":"thread.step_results_snapshot","payload":{"runId":"run1","results":[{"itemId":"a","title":null,"result":"多云，14°C"},{"itemId":"b","title":"查了预报","result":"网站没回应"}],"generatedAt":"2026-12-28T00:00:01Z"}}"#
        let exchange = RecordingExchange([HTTPExchangeResponse(status: 200, body: Data(answer.utf8))])
        let http = DeviceHTTPClient(exchange: exchange)
        http.use(DeviceCredentials(origin: try #require(URL(string: "https://himawari.example.test/")), deviceId: "dev_AAAAAAAAAAAAAAAAAAAAAA", deviceKey: try SoftwareKeySigner()))
        let results = try await DeviceAPI(http: http).stepResults(threadId: "t1", runId: "run1", locale: .japanese, itemIds: ["a", "b"], write: true)
        #expect(results == [StepResult(itemId: "a", result: "多云，14°C"), StepResult(itemId: "b", title: "查了预报", result: "网站没回应")])
        let body = try #require(exchange.requests.last?.httpBody)
        let sent = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
        let payload = try #require(sent["payload"] as? [String: Any])
        #expect(sent["type"] as? String == "thread.step_results")
        #expect(payload["locale"] as? String == "ja")
        #expect(payload["itemIds"] as? [String] == ["a", "b"])
        #expect(payload["write"] as? Bool == true)
        #expect(Set(payload.keys) == ["threadId", "runId", "locale", "itemIds", "write"])
    }
}
