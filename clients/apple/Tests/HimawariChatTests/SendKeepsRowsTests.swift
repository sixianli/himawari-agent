import Foundation
@testable import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct SendKeepsRowsTests {
    private func committed(_ id: String) throws -> ThreadMessage {
        let json = #"{"messageId":"\#(id)","sequence":1,"role":"owner","contentRef":"text:\#(id)","status":"committed","committedAt":"2026-12-09T01:00:00Z"}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    @Test func aMessageKeepsOneRowFromQueuedToSentToSaved() throws {
        let outgoing = OutgoingMessage(messageId: "m-9", threadId: "t", expectedRevision: 1, text: "明天提醒我", createdAt: Date())
        let queued = ChatRow.queued(OutboxItem(message: outgoing, state: .waiting, attempts: 0, lastErrorCode: nil))
        let sent = ChatRow.sent(outgoing)
        let saved = ChatRow.message(try committed("m-9"))
        #expect(queued.id == sent.id)
        #expect(sent.id == saved.id)
    }

    @Test func aSentMessageAppearsWithItsOwnTimeSoNoTimeLineJumpsInWhenTheServerConfirms() {
        let created = Date()
        let outgoing = OutgoingMessage(messageId: "m-9", threadId: "t", expectedRevision: 1, text: "明天提醒我", createdAt: created)
        #expect(ChatRow.sent(outgoing).entry(in: .empty).at == created)
    }

    @Test func newRowsAtTheEndRiseWhileEarlierRowsStayPut() {
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "b"], to: ["a", "b", "c"]) == [2])
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "b", "job:b"], to: ["a", "b", "job:b", "streaming:r"]) == [3])
    }

    @Test func theFinishedAnswerTakesOverFromTheAnswerBeingWrittenWithoutRising() {
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "q", "streaming:r"], to: ["a", "q", "message:answer"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "q", "job:q", "streaming:r"], to: ["a", "q", "message:answer"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "q", "job:q"], to: ["a", "q", "message:answer"]) == [2])
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "q", "streaming:r1", "streaming:r2"], to: ["a", "q", "streaming:r2", "message:answer"]) == nil)
    }

    @Test func theFinishedAnswerIsKnownAsTheAnswerThatWasBeingWritten() throws {
        let json = #"{"messageId":"answer","sequence":2,"role":"agent","runId":"r","contentRef":"text:answer","status":"committed","committedAt":"2026-12-09T01:00:00Z"}"#
        let finished = ChatRow.message(try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8)))
        let question = ChatRow.message(try committed("q"))
        #expect(TranscriptArrivals.handedOver(from: ["message:q", "streaming:r"], to: [question, finished]) == ["streaming:r": "message:answer"])
        #expect(TranscriptArrivals.handedOver(from: ["message:q", "streaming:other"], to: [question, finished]) == [:])
        #expect(TranscriptArrivals.handedOver(from: ["message:q", "message:answer", "streaming:r"], to: [question, finished]) == [:])
        #expect(TranscriptArrivals.handedOver(from: ["message:q", "streaming:r"], to: [question, .streaming(runId: "r")]) == [:])
    }

    @Test func nothingRisesWhenOlderMessagesArePrependedOrTheOrderIsReshuffled() {
        #expect(TranscriptArrivals.atTheEnd(from: ["b", "c"], to: ["a", "b", "c"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "b", "c"], to: ["c", "b", "a"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: ["a", "b"], to: ["a", "b"]) == nil)
        #expect(TranscriptArrivals.atTheEnd(from: [], to: ["a"]) == nil)
    }
}
