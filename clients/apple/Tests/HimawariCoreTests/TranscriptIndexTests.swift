import Foundation
@testable import HimawariCore
import Testing

@Suite struct TranscriptIndexTests {
    @Test func messagesAndRunsAreFoundByTheirIdAndUnknownOnesAreNot() {
        let answer = Chat.message("a1", .agent, run: "r1")
        let index = TranscriptIndex(messages: [Chat.message("q1", .owner, run: "r1"), answer], runs: [Chat.run("r1", for: "q1", .done)])
        #expect(index.message("a1") == answer)
        #expect(index.message("gone") == nil)
        #expect(index.position(ofRun: "r1") == 0)
        #expect(index.position(ofRun: "r9") == nil)
        #expect(index.latestQuestion == "q1")
        #expect(TranscriptIndex.empty.latestQuestion == nil)
    }

    @Test func anApprovalSitsUnderItsQuestionsLineOrUnderTheRoundsLastWordsOrNowhere() throws {
        let waiting = Chat.run("r1", for: "q1", .waiting)
        let spoke = Chat.run("event", for: nil, .done)
        let silent = Chat.run("quiet", for: nil, .waiting)
        let index = TranscriptIndex(
            messages: [Chat.message("q1", .owner, run: "r1"), Chat.message("q2", .owner, run: "r2"), Chat.message("tip", .agent, run: "event"), Chat.message("tip2", .agent, run: "event")],
            runs: [waiting, spoke, silent]
        )
        #expect(try index.entries[#require(index.placeForApproval(of: waiting))] == .process(.init(messageId: "q1", runId: "r1")))
        #expect(try index.entries[#require(index.placeForApproval(of: spoke))] == .message(Chat.message("tip2", .agent, run: "event")))
        #expect(index.placeForApproval(of: silent) == nil)
    }

    @Test func anIndexCoversAThreadWhileOnlyTheStepMovesAndStopsOnceSomethingChangesPlace() {
        let messages = [Chat.message("q1", .owner, run: "r1")]
        let index = TranscriptIndex(messages: messages, runs: [Chat.run("r1", for: "q1", Chat.step("一"))])
        #expect(index.covers(messages: messages, runs: [Chat.run("r1", for: "q1", Chat.step("二"))]))
        #expect(!index.covers(messages: messages, runs: [Chat.run("r1", for: "q1", .waiting)]))
        #expect(!index.covers(messages: messages, runs: [Chat.run("r1", for: "q1", Chat.step("一"), inBackground: true)]))
        #expect(!index.covers(messages: messages, runs: [Chat.run("r1", for: "q1", Chat.step("一"))], writing: ["r1"]))
        #expect(!index.covers(messages: messages, runs: [Chat.run("r1", for: "q1", Chat.step("一"), below: true)]))
        #expect(!index.covers(messages: messages + [Chat.message("a1", .agent, run: "r1")], runs: [Chat.run("r1", for: "q1", Chat.step("一"))]))
    }
}
