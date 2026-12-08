import Foundation
import Testing
@testable import HimawariCore

@Suite struct StepDetailTests {
    @Test func aStepKeepsWhatTheToolWasGivenAndWhatCameBack() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "web_search", occurredAt: at, activity: "搜 东京天气", activityIcon: "world-search", input: #"{"query":"东京 天气"}"#),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .completed, name: "web_search", occurredAt: at.addingTimeInterval(3), output: "晴，21°C"),
        ]
        let steps = ProcessLine.steps(from: records)
        #expect(steps.count == 1)
        #expect(steps.first?.input == #"{"query":"东京 天气"}"#)
        #expect(steps.first?.output == "晴，21°C")
        #expect(steps.first?.endedAt.timeIntervalSince(steps.first!.startedAt) == 3)
    }

    @Test func theInputIsShownAsReadableFieldsNotRawJSON() {
        let fields = StepInputField.fields(of: #"{"url":"https://nhk.or.jp","query":"  东京  ","pages":["a","b"],"limit":5,"empty":""}"#)
        #expect(fields == [
            StepInputField(key: "limit", value: "5"),
            StepInputField(key: "pages", value: "a\nb"),
            StepInputField(key: "query", value: "东京"),
            StepInputField(key: "url", value: "https://nhk.or.jp"),
        ])
        #expect(StepInputField.fields(of: "not json").isEmpty)
        #expect(StepInputField.fields(of: nil).isEmpty)
    }
}

@Suite struct RoundStepsTests {
    @Test func aRoundWhoseRecordsCouldNotBeReadNeverSaysItUsedNoTools() {
        #expect(RoundSteps.of(records: nil, failed: true) == .unreadable)
        #expect(RoundSteps.of(records: nil, failed: false) == .loading)
        #expect(RoundSteps.of(records: [], failed: false) == .noTools)
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let used = [ExecutionRecord(id: "a", sequence: 1, itemId: "c", kind: .tool, phase: .completed, name: "web_search", occurredAt: at)]
        guard case let .steps(steps) = RoundSteps.of(records: used, failed: true) else {
            Issue.record("a round with a tool record shows no steps")
            return
        }
        #expect(steps.count == 1)
    }
}
