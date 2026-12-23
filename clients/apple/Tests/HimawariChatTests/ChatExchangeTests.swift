import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct ChatExchangeTests {
    private typealias Said = (id: String, role: String, run: String?)

    private func detail(_ messages: [Said], runs: [(id: String, status: String)]) throws -> ThreadDetail {
        let at = "2026-12-23T09:00:00Z"
        let object: [String: Any] = [
            "thread": ["threadId": "thread-main", "revision": 1, "status": "active", "titleRef": "title", "answerLocale": "zh-CN", "messageWatermark": messages.count, "createdAt": at, "updatedAt": at],
            "messages": messages.enumerated().map { index, said in
                var message: [String: Any] = ["messageId": said.id, "sequence": index + 1, "role": said.role, "contentRef": "text:\(said.id)", "status": "committed", "committedAt": at]
                if let run = said.run { message["runId"] = run }
                return message
            },
            "runs": runs.map { ["runId": $0.id, "revision": 1, "status": $0.status] },
            "nextSequence": NSNull(),
        ]
        return try JSONDecoder().decode(ThreadDetail.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func exchange(_ id: String, _ detail: ThreadDetail, streaming: (runId: String, text: String)? = nil) -> ChatExchange? {
        ChatExchange(id, in: detail, streaming: streaming) { $0.replacingOccurrences(of: "text:", with: "said ") }
    }

    @Test func anAnswerToAnEarlierQuestionIsNotMistakenForThisOne() throws {
        let detail = try detail(
            [("q1", "owner", "run-1"), ("a1", "agent", "run-1"), ("q2", "owner", "run-2")],
            runs: [("run-1", "completed"), ("run-2", "running")]
        )
        let asked = try #require(exchange("q2", detail))
        #expect(asked.answer == nil)
        #expect(asked.openRunId == "run-2")
    }

    @Test func theAnswerStopsAtItsOwnRound() throws {
        let detail = try detail(
            [("q1", "owner", "run-1"), ("a1", "agent", "run-1"), ("a2", "agent", "run-1"), ("later", "agent", "run-2")],
            runs: [("run-1", "completed"), ("run-2", "completed")]
        )
        let asked = try #require(exchange("q1", detail))
        #expect(asked.answer == "said a1\n\nsaid a2")
        #expect(asked.openRunId == nil)
    }

    @Test func theAnswerBeingWrittenShowsWhileItIsWritten() throws {
        let detail = try detail([("q1", "owner", "run-1")], runs: [("run-1", "running")])
        let asked = try #require(exchange("q1", detail, streaming: ("run-1", "half a sen")))
        #expect(asked.answer == "half a sen")
        #expect(asked.openRunId == "run-1")
    }

    @Test func whatIsBeingWrittenForAnotherQuestionStaysOut() throws {
        let detail = try detail(
            [("q1", "owner", "run-1"), ("q2", "owner", "run-2")],
            runs: [("run-1", "running"), ("run-2", "queued")]
        )
        let asked = try #require(exchange("q2", detail, streaming: ("run-1", "for the first one")))
        #expect(asked.answer == nil)
    }

    @Test func aFinishedAnswerIsNotShownTwice() throws {
        let detail = try detail([("q1", "owner", "run-1"), ("a1", "agent", "run-1")], runs: [("run-1", "completed")])
        let asked = try #require(exchange("q1", detail, streaming: ("run-1", "said a1")))
        #expect(asked.answer == "said a1")
    }

    @Test func aMessageThatHasNotArrivedHasNoExchange() throws {
        #expect(exchange("q9", try detail([], runs: [])) == nil)
    }
}
