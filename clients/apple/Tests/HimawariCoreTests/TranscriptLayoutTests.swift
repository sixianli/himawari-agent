import Foundation
import Testing
@testable import HimawariCore

@Suite struct TranscriptLayoutTests {
    private func message(_ id: String, _ sequence: Int, _ role: MessageRole, run: String?) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: role, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: "2026-11-28T02:00:00Z")
    }

    private func run(_ id: String, _ status: String) -> ThreadRunSummary {
        ThreadRunSummary(runId: id, revision: 1, status: status)
    }

    @Test func aRunThatFailedWithoutAnyReplyShowsRightUnderTheQuestionInsteadOfVanishing() {
        let question = message("q", 1, .owner, run: "r1")
        let later = message("q2", 2, .owner, run: "r2")
        let answer = message("a2", 3, .agent, run: "r2")
        let entries = TranscriptLayout.entries(messages: [question, later, answer], runs: [run("r1", "failed"), run("r2", "completed")])
        #expect(entries == [.message(question), .process(runId: "r1"), .message(later), .process(runId: "r2"), .message(answer)])
        #expect(TranscriptLayout.line(records: nil, runStatus: "failed") == .failed(steps: [], seconds: 0, failure: nil))
    }

    @Test func aRunWhoseResultIsUnconfirmedSaysSomethingWentWrongUnderTheQuestionAndOffersRetry() {
        let question = message("q", 1, .owner, run: "r1")
        let later = message("q2", 2, .owner, run: "r2")
        let entries = TranscriptLayout.entries(messages: [question, later], runs: [run("r1", "reconciling_external_result"), run("r2", "running")])
        #expect(entries == [.message(question), .process(runId: "r1"), .message(later), .process(runId: "r2")])
        let line = TranscriptLayout.line(records: nil, runStatus: "reconciling_external_result")
        #expect(line == .unconfirmed(steps: []))
        #expect(line?.isInProgress == false)
        #expect(line?.offersRetry == true)
        #expect(TranscriptLayout.line(records: nil, runStatus: "failed")?.offersRetry == true)
        #expect(TranscriptLayout.line(records: nil, runStatus: "accepted")?.offersRetry == false)
        #expect(TranscriptLayout.line(records: nil, runStatus: "cancelled")?.offersRetry == false)
    }

    @Test func onlyTheLatestQuestionWithoutFilesCanBeAskedAgain() {
        let first = message("q1", 1, .owner, run: "r1")
        let second = message("q2", 2, .owner, run: "r2")
        #expect(TranscriptLayout.resendableQuestion(of: "r2", in: [first, second]) == second)
        #expect(TranscriptLayout.resendableQuestion(of: "r1", in: [first, second]) == nil)
        var withFile = second
        withFile.files = [MessageFile(fileId: "f", name: "a.pdf", kind: .pdf, mediaType: "application/pdf", sizeBytes: 1)]
        #expect(TranscriptLayout.resendableQuestion(of: "r2", in: [first, withFile]) == nil)
    }

    @Test func aStoppedRunWithoutAReplySaysItStopped() {
        let question = message("q", 1, .owner, run: "r1")
        let entries = TranscriptLayout.entries(messages: [question], runs: [run("r1", "cancelled")])
        #expect(entries == [.message(question), .process(runId: "r1")])
        #expect(TranscriptLayout.line(records: nil, runStatus: "cancelled") == .stopped(steps: [], seconds: 0))
    }

    @Test func aCompletedRunWithoutAReplyStillShowsNothing() {
        let question = message("q", 1, .owner, run: "r1")
        #expect(TranscriptLayout.entries(messages: [question], runs: [run("r1", "completed")]) == [.message(question)])
        #expect(TranscriptLayout.line(records: nil, runStatus: "completed") == nil)
    }

    @Test func aFailedRunThatDidReplyShowsItsRowOnceAboveTheReply() {
        let question = message("q", 1, .owner, run: "r1")
        let answer = message("a", 2, .agent, run: "r1")
        let entries = TranscriptLayout.entries(messages: [question, answer], runs: [run("r1", "failed")])
        #expect(entries == [.message(question), .process(runId: "r1"), .message(answer)])
    }

    @Test func aRunStillWorkingShowsItIsGettingReadyAtTheBottom() {
        let question = message("q", 1, .owner, run: "r1")
        let entries = TranscriptLayout.entries(messages: [question], runs: [run("r1", "accepted")])
        #expect(entries == [.message(question), .process(runId: "r1")])
        #expect(TranscriptLayout.line(records: nil, runStatus: "accepted") == .preparing)
    }

    @Test func aMessageTheServerAcceptedShowsThinkingBeforeItsRunArrives() {
        #expect(TranscriptLayout.awaitsReply(runs: [], acceptedNotShown: true))
        #expect(TranscriptLayout.awaitsReply(runs: [run("r0", "completed")], acceptedNotShown: true))
    }

    @Test func thinkingIsNotShownTwiceOnceTheRunIsListed() {
        #expect(!TranscriptLayout.awaitsReply(runs: [run("r1", "accepted")], acceptedNotShown: true))
        #expect(!TranscriptLayout.awaitsReply(runs: [run("r1", "waiting_for_owner")], acceptedNotShown: true))
    }

    @Test func nothingSentMeansNoThinkingRow() {
        #expect(!TranscriptLayout.awaitsReply(runs: [], acceptedNotShown: false))
        #expect(!TranscriptLayout.awaitsReply(runs: [run("r0", "failed")], acceptedNotShown: false))
    }
}
