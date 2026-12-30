import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct HeldMessagesTests {
    private func message(_ id: String, _ sequence: Int, status: String = "committed") throws -> ThreadMessage {
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"owner","contentRef":"ref-\#(id)","status":"\#(status)","committedAt":"2026-11-30T00:49:00Z"}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private func summary(revision: Int = 1, removal: Int = 0) throws -> ThreadSummary {
        let json = #"{"threadId":"t","revision":\#(revision),"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":3,"removalRevision":\#(removal),"createdAt":"2026-11-30T00:00:00Z","updatedAt":"2026-11-30T00:00:00Z"}"#
        return try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
    }

    @Test func aFreshFetchNeverDropsMessagesAlreadyHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched, readWhole: true).messages.map(\.messageId) == ["a", "b", "c"])
    }

    @Test func fetchedMessagesReplaceHeldOnesWithTheSameId() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1, status: "partial")], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [try message("a", 1)], runs: [], nextSequence: nil)
        let merged = HeldMessages.keeping(held, in: fetched, readWhole: true)
        #expect(merged.messages.count == 1)
        #expect(merged.messages[0].status == .committed)
    }

    @Test func anEmptyFetchKeepsEverythingHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched, readWhole: true).messages.count == 2)
    }

    @Test func roundsDeletedOnTheServerLeaveThePhoneToo() throws {
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [try message("a", 1), try message("b", 2), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(revision: 5, removal: 5), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.changedWhatIsLeft(since: held, in: fetched))
        let kept = HeldMessages.keeping(held, in: fetched, readWhole: true)
        #expect(kept.messages.map(\.messageId) == ["c"])
        #expect(HeldMessages.gone(from: held, in: kept).map(\.messageId) == ["a", "b"])
    }

    @Test func aNewMessageAloneDropsNothingThatWasNotReadAgain() throws {
        let held = ThreadDetail(thread: try summary(revision: 5, removal: 2), messages: [try message("a", 1), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(revision: 6, removal: 2), messages: [try message("c", 3), try message("d", 4)], runs: [], nextSequence: nil)
        #expect(!HeldMessages.changedWhatIsLeft(since: held, in: fetched))
        #expect(HeldMessages.keeping(held, in: fetched, readWhole: true).messages.map(\.messageId) == ["a", "c", "d"])
        #expect(HeldMessages.gone(from: nil, in: fetched).isEmpty)
    }

    @Test func anAnswerFromBeforeTheDeletionDoesNotBringTheRoundBack() throws {
        let held = ThreadDetail(thread: try summary(revision: 5, removal: 5), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        let older = ThreadDetail(thread: try summary(revision: 4), messages: [try message("a", 1), try message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: older, readWhole: true) == held)
    }

    @Test func theSavedCopyKeepsOnlyTextsThatAreStillShown() throws {
        let detail = ThreadDetail(thread: try summary(), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        let saved = ThreadCacheSnapshot.current(threads: [try summary()], texts: ["ref-a": "删掉的话", "ref-c": "留着的话"], details: ["t": detail])
        #expect(saved.texts == ["ref-c": "留着的话"])
    }

    @Test func aSlowOlderAnswerNeverTurnsAFinishedRoundBackIntoARunningOne() throws {
        let finished = ThreadRunSummary(runId: "r1", revision: 8, status: "succeeded")
        let started = ThreadRunSummary(runId: "r2", revision: 1, status: "running")
        let held = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [finished, started], nextSequence: nil)
        let older = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [ThreadRunSummary(runId: "r1", revision: 7, status: "running")], nextSequence: nil)
        let merged = HeldMessages.keeping(held, in: older, readWhole: true)
        #expect(merged.runs == [finished, started])
        #expect(merged.thread.revision == 5)
    }

    @Test func aNewerAnswerReplacesTheRoundsAndTheThread() throws {
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [ThreadRunSummary(runId: "r1", revision: 7, status: "running")], nextSequence: nil)
        let newer = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [ThreadRunSummary(runId: "r1", revision: 8, status: "succeeded")], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: newer, readWhole: true) == newer)
    }

    @Test func readingOnlyTheEndKeepsTheEarlierRoundsAndUpdatesTheOnesItBrings() throws {
        let first = ThreadRunSummary(runId: "r1", revision: 3, status: "completed")
        let working = ThreadRunSummary(runId: "r2", revision: 1, status: "running")
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [first, working], nextSequence: nil)
        let ended = ThreadRunSummary(runId: "r2", revision: 2, status: "completed")
        let asked = ThreadRunSummary(runId: "r3", revision: 1, status: "accepted")
        let end = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [ended, asked], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: end, readWhole: false).runs == [first, ended, asked])
        #expect(HeldMessages.keeping(held, in: end, readWhole: true).runs == [ended, asked])
    }

    @Test func theRecentReadStartsRightBeforeTheLastMessagesHeld() throws {
        #expect(HeldMessages.recentStart(nil) == 0)
        let few = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2)], runs: [], nextSequence: nil)
        #expect(HeldMessages.recentStart(few) == 0)
        let many = ThreadDetail(thread: try summary(), messages: try (1...100).map { try message("m\($0)", $0) }, runs: [], nextSequence: nil)
        #expect(HeldMessages.recentStart(many) == 100 - HeldMessages.recentCount)
    }
}
