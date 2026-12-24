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

    @Test func aStepNamesTheToolReallyInUseWhateverTheActivitySaysAndAnUnrecognizedRecordNamesNone() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "memory_search", occurredAt: at, activity: "在网上搜大阪", activityIcon: "world-search"),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-2", kind: .unrecognized, phase: .updated, name: "web_search", occurredAt: at.addingTimeInterval(1)),
        ]
        #expect(ProcessLine.steps(from: records).map(\.tool) == ["memory_search", nil])
    }

    @Test func aBrowserStepPointsAtThePictureTakenThenAndOtherStepsHaveNone() {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let records = [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .started, name: "browser", occurredAt: at, activity: "打开 bilibili.com", activityIcon: "world"),
            ExecutionRecord(id: "b:image", sequence: 2, itemId: "call-1", kind: .status, phase: .updated, name: ProcessLine.imageRecordName, occurredAt: at.addingTimeInterval(2)),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .completed, name: "browser", occurredAt: at.addingTimeInterval(2)),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-2", kind: .tool, phase: .completed, name: "web_search", occurredAt: at.addingTimeInterval(3), activity: "搜 东京天气", activityIcon: "world-search"),
            ExecutionRecord(id: "d:image", sequence: 4, itemId: "call-3", kind: .status, phase: .updated, name: ProcessLine.imageRecordName, occurredAt: at.addingTimeInterval(4)),
        ]
        let steps = ProcessLine.steps(from: records)
        #expect(steps.map(\.id) == ["call-1", "call-2"])
        #expect(steps.first?.imageSequence == 2)
        #expect(steps.last?.imageSequence == nil)
    }

    @Test func aStepKeepsTheNamesOfWhatWentInApartFromTheNamesOfWhatCameBack() throws {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let went = [JSONField(key: "url", label: "网址")]
        let came = [JSONField(key: "markdown", label: "正文"), JSONField(key: "url", label: "网址", role: .origin)]
        let step = try #require(ProcessLine.steps(from: [
            ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .updated, name: "web_fetch", occurredAt: at, input: #"{"url":"https://nhk.or.jp"}"#, fields: went),
            ExecutionRecord(id: "b", sequence: 2, itemId: "call-1", kind: .tool, phase: .completed, name: "web_fetch", occurredAt: at, output: #"{"url":"https://nhk.or.jp","markdown":"晴"}"#, fields: came),
            ExecutionRecord(id: "c", sequence: 3, itemId: "call-1", kind: .tool, phase: .completed, name: "web_fetch", occurredAt: at, fields: []),
        ]).first)
        #expect(step.inputFields == went)
        #expect(step.outputFields == came)
        #expect(JSONReading.of(try #require(step.input), fields: step.inputFields)?.content.map(\.name) == [.label("网址")])
        let older = try #require(ProcessLine.steps(from: [ExecutionRecord(id: "a", sequence: 1, itemId: "call-1", kind: .tool, phase: .updated, name: "web_fetch", occurredAt: at, input: "{}")]).first)
        #expect(older.inputFields.isEmpty)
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
