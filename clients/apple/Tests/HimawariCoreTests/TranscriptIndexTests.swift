import Foundation
@testable import HimawariCore
import Testing

@Suite struct TranscriptIndexTests {
    private func message(_ id: String, _ sequence: Int, _ role: MessageRole, run: String? = nil) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: role, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: run, committedAt: "2026-12-22T02:00:00Z")
    }

    private func run(_ id: String, _ status: String, revision: Int = 1) -> ThreadRunSummary {
        ThreadRunSummary(runId: id, revision: revision, status: status)
    }

    @Test func messagesAndRunsAreFoundByTheirIdAndUnknownOnesAreNot() {
        let answer = message("a1", 2, .agent, run: "r1")
        let index = TranscriptIndex(messages: [message("q1", 1, .owner, run: "r1"), answer], runs: [run("r1", "completed")])
        #expect(index.message("a1") == answer)
        #expect(index.message("gone") == nil)
        #expect(index.run("r1")?.status == "completed")
        #expect(index.run("r9") == nil)
    }

    @Test func aRunEndsAtItsLastAnswerAndAnOwnersMessageDoesNotCountAsItsAnswer() {
        let index = TranscriptIndex(
            messages: [message("q1", 1, .owner, run: "r1"), message("a1", 2, .agent, run: "r1"), message("a2", 3, .agent, run: "r1"), message("q2", 4, .owner, run: "r2")],
            runs: [run("r1", "completed"), run("r2", "completed")]
        )
        #expect(index.lastEntry(ofRun: "r1").map { index.entries[$0] } == .message(message("a2", 3, .agent, run: "r1")))
        #expect(index.lastEntry(ofRun: "r2") == nil)
    }

    @Test func aRunWaitingForTheOwnerIsOpenButNotWorking() {
        #expect(TranscriptIndex(messages: [], runs: [run("r1", "waiting_for_owner")]).hasOpenRun)
        #expect(TranscriptIndex(messages: [], runs: [run("r1", "waiting_for_owner")]).workingRun == nil)
        #expect(TranscriptIndex(messages: [], runs: [run("r1", "running"), run("r2", "accepted")]).workingRun?.runId == "r2")
        #expect(!TranscriptIndex(messages: [], runs: [run("r1", "completed"), run("r2", "failed"), run("r3", "cancelled")]).hasOpenRun)
        #expect(!TranscriptIndex.empty.hasOpenRun)
    }

    @Test func anIndexStopsCoveringAThreadOnceAMessageOrARunChanges() {
        let messages = [message("q1", 1, .owner, run: "r1")]
        let runs = [run("r1", "running")]
        let index = TranscriptIndex(messages: messages, runs: runs)
        #expect(index.covers(messages: messages, runs: runs))
        #expect(!index.covers(messages: messages, runs: [run("r1", "completed", revision: 2)]))
        #expect(!index.covers(messages: messages + [message("a1", 2, .agent, run: "r1")], runs: runs))
    }
}
