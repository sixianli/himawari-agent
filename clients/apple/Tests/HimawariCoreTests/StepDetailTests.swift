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

    @Test func aStepKeepsTheNamesOfWhatWentInApartFromTheNamesOfWhatCameBack() throws {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let went = [JSONField(key: "url", label: "网址")]
        let came = [JSONField(key: "markdown", label: "正文"), JSONField(key: "url", label: "网址", role: .origin)]
        let step = try #require(ProcessStep.all(in: [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .updated, name: "web_fetch", occurredAt: at, input: #"{"url":"https://nhk.or.jp"}"#, fields: went),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .completed, name: "web_fetch", occurredAt: at, output: #"{"url":"https://nhk.or.jp","markdown":"晴"}"#, fields: came),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-1", kind: .tool, phase: .completed, name: "web_fetch", occurredAt: at, fields: []),
        ]).first)
        #expect(step.inputFields == went)
        #expect(step.outputFields == came)
        #expect(JSONReading.of(try #require(step.input), fields: step.inputFields)?.content.map(\.name) == [.label("网址")])
        let older = try #require(ProcessStep.all(in: [ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .updated, name: "web_fetch", occurredAt: at, input: "{}")]).first)
        #expect(older.inputFields.isEmpty)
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
