import Foundation
import Testing
@testable import HimawariCore

@Suite struct ExecutionMergeTests {
    private func step(_ sequence: Int, id: String? = nil, text: String = "") -> ExecutionRecord {
        ExecutionRecord(id: id ?? "e\(sequence)", sequence: sequence, itemId: "tool:\(sequence)", kind: id?.hasPrefix("live:") == true ? .status : .tool, phase: .started, name: "web_search", text: text, occurredAt: Date(timeIntervalSince1970: 1_800_000_000 + Double(sequence)))
    }

    private func push(after: Int, through: Int, _ records: [ExecutionRecord], status: String = "running") -> ExecutionPush {
        ExecutionPush(threadId: "t1", runId: "r1", runRevision: 2, runStatus: status, afterSequence: after, traceSequence: through, records: records)
    }

    @Test func appendsPushedStepsAfterTheOnesAlreadyShown() {
        let merged = ExecutionMerge.appending(push(after: 2, through: 4, [step(3), step(4)]), to: [step(1), step(2)], shownThrough: 2)
        #expect(merged?.map(\.id) == ["e1", "e2", "e3", "e4"])
    }

    @Test func aPushRepeatingStepsAlreadyShownAddsNothingTwice() {
        let merged = ExecutionMerge.appending(push(after: 0, through: 2, [step(1), step(2)]), to: [step(1), step(2)], shownThrough: 2)
        #expect(merged?.map(\.id) == ["e1", "e2"])
    }

    @Test func aGapAsksToCatchUpInsteadOfGuessing() {
        #expect(ExecutionMerge.appending(push(after: 5, through: 6, [step(6)]), to: [step(1), step(2)], shownThrough: 2) == nil)
        #expect(ExecutionMerge.appending(push(after: 3, through: 4, [step(4)]), to: nil, shownThrough: nil) == nil)
        #expect(ExecutionMerge.appending(push(after: 0, through: 1, [step(1)]), to: nil, shownThrough: nil)?.map(\.id) == ["e1"])
    }

    @Test func theLatestWritingProgressReplacesTheOldAndGoesWhenThePushHasNone() {
        let first = ExecutionMerge.appending(push(after: 1, through: 1, [step(1, id: "live:c:writing", text: "120")]), to: [step(1)], shownThrough: 1)
        let grown = ExecutionMerge.appending(push(after: 1, through: 1, [step(1, id: "live:c:writing", text: "4096")]), to: first, shownThrough: 1)
        #expect(grown?.filter(ExecutionMerge.isLive).map(\.text) == ["4096"])
        let done = ExecutionMerge.appending(push(after: 1, through: 2, [step(2)]), to: grown, shownThrough: 1)
        #expect(done?.contains(where: ExecutionMerge.isLive) == false)
        #expect(done?.map(\.id) == ["e1", "e2"])
    }
}
