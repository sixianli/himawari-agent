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
        let steps = ProcessStep.all(in: records)
        #expect(steps.count == 1)
        #expect(steps.first?.input == #"{"query":"东京 天气"}"#)
        #expect(steps.first?.output == "晴，21°C")
        #expect(steps.first?.endedAt.timeIntervalSince(steps.first!.startedAt) == 3)
    }

    @Test func aStepNamesTheToolReallyInUseWhateverTheActivitySaysAndAnUnrecognizedRecordNamesNone() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "memory_search", occurredAt: at, activity: "在网上搜大阪", activityIcon: "world-search"),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-2", kind: .unrecognized, phase: .updated, name: "web_search", occurredAt: at.addingTimeInterval(1)),
        ]
        #expect(ProcessStep.all(in: records).map(\.tool) == ["memory_search", nil])
    }

    @Test func aStepKeepsTheMotionItStartedWithAndTakesTheMoreExactOneThatFollows() throws {
        let line = #"{"id":"a","sequence":1,"itemId":"call-1","kind":"tool","phase":"started","name":"browser","text":"","motion":"window.read","occurredAt":"2026-12-25T00:00:00Z"}"#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let started = try decoder.decode(ExecutionRecord.self, from: Data(line.utf8))
        let fromAnOlderServer = try decoder.decode(ExecutionRecord.self, from: Data(line.replacingOccurrences(of: #""motion":"window.read","#, with: "").utf8))
        let exact = ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .updated, name: "browser", occurredAt: started.occurredAt, motion: "window.edit")
        let ended = ExecutionRecord(id: "c", sequence: 3, itemId: "call-1", kind: .tool, phase: .completed, name: "browser", occurredAt: started.occurredAt, motion: "")
        #expect(ProcessStep.all(in: [started]).map(\.motion) == ["window.read"])
        #expect(ProcessStep.all(in: [started, exact, ended]).map(\.motion) == ["window.edit"])
        #expect(ProcessStep.all(in: [fromAnOlderServer]).map(\.motion) == [nil])
    }

    @Test func aBrowserStepPointsAtThePictureTakenThenAndOtherStepsHaveNone() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "browser", occurredAt: at, activity: "打开 bilibili.com", activityIcon: "world"),
            ExecutionRecord(id: "b:image", sequence: 2, itemId: "call-1", kind: .status, phase: .updated, name: ProcessStep.imageRecordName, occurredAt: at.addingTimeInterval(2)),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .completed, name: "browser", occurredAt: at.addingTimeInterval(2)),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-2", kind: .tool, phase: .completed, name: "web_search", occurredAt: at.addingTimeInterval(3), activity: "搜 东京天气", activityIcon: "world-search"),
            ExecutionRecord(id: "d:image", sequence: 4, itemId: "call-3", kind: .status, phase: .updated, name: ProcessStep.imageRecordName, occurredAt: at.addingTimeInterval(4)),
        ]
        let steps = ProcessStep.all(in: records)
        #expect(steps.map(\.id) == ["call-1", "call-2"])
        #expect(steps.first?.imageSequence == 2)
        #expect(steps.last?.imageSequence == nil)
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
        #expect(RoundSteps.of(records: nil, failed: true, line: nil) == .unreadable)
        #expect(RoundSteps.of(records: nil, failed: false, line: nil) == .loading)
        #expect(RoundSteps.of(records: [], failed: false, line: .done) == .noTools)
        #expect(RoundSteps.of(records: [], failed: false, line: .queued) == .underWay(.queued))
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let used = [ExecutionRecord(id: "a", sequence: 1, itemId: "c", kind: .tool, phase: .completed, name: "web_search", occurredAt: at)]
        guard case let .steps(steps) = RoundSteps.of(records: used, failed: true, line: nil) else {
            Issue.record("a round with a tool record shows no steps")
            return
        }
        #expect(steps.count == 1)
    }
}
