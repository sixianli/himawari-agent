import Testing
@testable import HimawariChat

struct TranscriptWaitingTests {
    @Test func theSameRowsHaveNoDifference() {
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b"], to: ["a", "b"], changed: []) == nil)
        #expect(TranscriptWaiting.firstDifference(from: [], to: [], changed: []) == nil)
    }

    @Test func theFirstRowThatMovedArrivedLeftOrChangedIsFound() {
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b", "c"], to: ["a", "b", "c"], changed: ["c"]) == 2)
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b"], to: ["a", "b", "c"], changed: []) == 2)
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b", "c"], to: ["a", "c"], changed: []) == 1)
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b"], to: ["older", "a", "b"], changed: []) == 0)
        #expect(TranscriptWaiting.firstDifference(from: ["a", "b"], to: ["a"], changed: []) == 1)
    }

    @Test func onlyWhatIsBelowTheRowsNearTheScreenWaits() {
        #expect(TranscriptWaiting.canWait(firstDifference: 9, nearThrough: 8))
        #expect(!TranscriptWaiting.canWait(firstDifference: 8, nearThrough: 8))
        #expect(!TranscriptWaiting.canWait(firstDifference: 0, nearThrough: 8))
        #expect(!TranscriptWaiting.canWait(firstDifference: 9, nearThrough: nil))
    }
}
