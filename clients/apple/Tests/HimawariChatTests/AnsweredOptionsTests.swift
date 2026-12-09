import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct AnsweredOptionsTests {
    private func message(_ id: String, sequence: Int, role: String, options: String? = nil) throws -> ThreadMessage {
        let optionsField = options.map { #","options":{"setId":"s-\#(id)","items":[\#($0)]}"# } ?? ""
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"\#(role)","contentRef":"text:\#(id)","status":"committed","committedAt":"2026-12-04T01:00:00Z"\#(optionsField)}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private func reply(state: String = "open") -> String {
        #"{"optionId":"o1","label":"接下来一周帮我盯睡眠和心率","reason":null,"action":null,"state":"\#(state)"},{"optionId":"dismiss","label":"不用了","reason":null,"action":null,"state":"open"}"#
    }

    @Test func optionsUnderTheLatestAnswerStayWhileTheOwnerHasNotReplied() throws {
        let rows: [ChatRow] = [
            .message(try message("a1", sequence: 1, role: "owner")),
            .message(try message("a2", sequence: 2, role: "agent", options: reply())),
        ]
        #expect(ChatRow.answeredOptions(in: rows).isEmpty)
    }

    @Test func optionsFoldOnceTheOwnerSaysAnythingAfterThem() throws {
        let options = try message("a2", sequence: 2, role: "agent", options: reply())
        let chosen = try message("a3", sequence: 3, role: "owner")
        #expect(ChatRow.answeredOptions(in: [.message(options), .message(chosen)]) == ["a2"])
        let sending = OutgoingMessage(messageId: "out-1", threadId: "t", expectedRevision: 1, text: "不用了", createdAt: Date())
        #expect(ChatRow.answeredOptions(in: [.message(options), .sent(sending)]) == ["a2"])
    }

    @Test func optionsFoldWhenTheServerSaysOneWasChosenOrWentStale() throws {
        for state in ["chosen", "stale"] {
            let options = try message("a2", sequence: 2, role: "agent", options: reply(state: state))
            #expect(ChatRow.answeredOptions(in: [.message(options)]) == ["a2"])
        }
    }

    @Test func anAgentFollowUpAloneDoesNotFoldTheOwnersChoices() throws {
        let options = try message("a2", sequence: 2, role: "agent", options: reply())
        let followUp = try message("a3", sequence: 3, role: "agent")
        #expect(ChatRow.answeredOptions(in: [.message(options), .message(followUp)]).isEmpty)
    }
}
