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
        #expect(HeldMessages.keeping(held, in: fetched, after: 2).messages.map(\.messageId) == ["a", "b", "c"])
    }

    @Test func aMessageTheServerTookBackLeavesTheChatEvenWhenItWasTheLastOne() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [try message("b", 2)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched, after: 1).messages.map(\.messageId) == ["a", "b"])
    }

    @Test func aSlowOlderAnswerDoesNotTakeAwayAMessageThatCameSince() throws {
        let held = ThreadDetail(thread: try summary(revision: 5), messages: [try message("a", 1), try message("b", 2)], runs: [], nextSequence: nil)
        let older = ThreadDetail(thread: try summary(revision: 4), messages: [try message("a", 1)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: older, after: 0).messages.map(\.messageId) == ["a", "b"])
    }

    @Test func fetchedMessagesReplaceHeldOnesWithTheSameId() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1, status: "partial")], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [try message("a", 1)], runs: [], nextSequence: nil)
        let merged = HeldMessages.keeping(held, in: fetched, after: 0)
        #expect(merged.messages.count == 1)
        #expect(merged.messages[0].status == .committed)
    }

    @Test func nothingNewAfterTheLastHeldMessageKeepsEverythingHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched, after: 2).messages.count == 2)
    }

    @Test func roundsDeletedOnTheServerLeaveThePhoneToo() throws {
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [try message("a", 1), try message("b", 2), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(revision: 5, removal: 5), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.changedWhatIsLeft(since: held, in: fetched))
        let kept = HeldMessages.keeping(held, in: fetched, after: 0)
        #expect(kept.messages.map(\.messageId) == ["c"])
        #expect(HeldMessages.gone(from: held, in: kept).map(\.messageId) == ["a", "b"])
    }

    @Test func aNewMessageAloneDropsNothingThatWasNotReadAgain() throws {
        let held = ThreadDetail(thread: try summary(revision: 5, removal: 2), messages: [try message("a", 1), try message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(revision: 6, removal: 2), messages: [try message("c", 3), try message("d", 4)], runs: [], nextSequence: nil)
        #expect(!HeldMessages.changedWhatIsLeft(since: held, in: fetched))
        #expect(HeldMessages.keeping(held, in: fetched, after: 2).messages.map(\.messageId) == ["a", "c", "d"])
        #expect(HeldMessages.gone(from: nil, in: fetched).isEmpty)
    }

    @Test func anAnswerFromBeforeTheDeletionDoesNotBringTheRoundBack() throws {
        let held = ThreadDetail(thread: try summary(revision: 5, removal: 5), messages: [try message("c", 3)], runs: [], nextSequence: nil)
        let older = ThreadDetail(thread: try summary(revision: 4), messages: [try message("a", 1), try message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: older, after: 0) == held)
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
        let merged = HeldMessages.keeping(held, in: older, after: 0)
        #expect(merged.runs == [finished, started])
        #expect(merged.thread.revision == 5)
    }

    @Test func aNewerAnswerReplacesTheRoundsAndTheThread() throws {
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [ThreadRunSummary(runId: "r1", revision: 7, status: "running")], nextSequence: nil)
        let newer = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [ThreadRunSummary(runId: "r1", revision: 8, status: "succeeded")], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: newer, after: 0) == newer)
    }

    @Test func readingOnlyTheEndKeepsTheEarlierRoundsAndUpdatesTheOnesItBrings() throws {
        let first = ThreadRunSummary(runId: "r1", revision: 3, status: "completed")
        let working = ThreadRunSummary(runId: "r2", revision: 1, status: "running")
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [first, working], nextSequence: nil)
        let ended = ThreadRunSummary(runId: "r2", revision: 2, status: "completed")
        let asked = ThreadRunSummary(runId: "r3", revision: 1, status: "accepted")
        let end = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [ended, asked], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: end, after: 1).runs == [first, ended, asked])
        #expect(HeldMessages.keeping(held, in: end, after: 0).runs == [ended, asked])
    }

    @Test func aRoundStillHeldAsWorkingIsLetGoWhenANewerReadNoLongerListsIt() throws {
        let asked = ThreadRunSummary(runId: "r1", revision: 3, status: "completed")
        let passedOver = ThreadRunSummary(runId: "r2", revision: 1, status: "running")
        let held = ThreadDetail(thread: try summary(revision: 4), messages: [], runs: [asked, passedOver], nextSequence: nil)
        let newer = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: newer, after: 1).runs == [asked])
        let older = ThreadDetail(thread: try summary(revision: 3), messages: [], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: older, after: 1).runs == [asked, passedOver])
        let stillGoing = ThreadDetail(thread: try summary(revision: 5), messages: [], runs: [passedOver], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: stillGoing, after: 1).runs == [asked, passedOver])
    }

    @Test func theRecentReadStartsRightBeforeTheLastMessagesHeld() throws {
        #expect(HeldMessages.recentStart(nil) == 0)
        let few = ThreadDetail(thread: try summary(), messages: [try message("a", 1), try message("b", 2)], runs: [], nextSequence: nil)
        #expect(HeldMessages.recentStart(few) == 0)
        let many = ThreadDetail(thread: try summary(), messages: try (1...100).map { try message("m\($0)", $0) }, runs: [], nextSequence: nil)
        #expect(HeldMessages.recentStart(many) == 100 - HeldMessages.recentCount)
    }
}
