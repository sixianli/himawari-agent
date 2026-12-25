import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct LettersLineTests {
    private func message(_ letters: String?) throws -> ThreadMessage {
        let field = letters.map { #","letters":\#($0)"# } ?? ""
        let json = #"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-24T01:00:00Z"\#(field)}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    @Test func anAnswerCarriesTheLettersItWasWrittenFrom() throws {
        let decoded = try message(#"[{"mailId":"own-mail:1","sender":"owner"},{"mailId":"own-mail:2","sender":"other"}]"#)
        #expect(decoded.letters == [MessageLetter(mailId: "own-mail:1", sender: .owner), MessageLetter(mailId: "own-mail:2", sender: .other)])
        #expect(LettersLine.summary(decoded.letters).contains("2"))
    }

    @Test func anAnswerFromAnOlderServerOrWithoutLettersCarriesNone() throws {
        #expect(try message(nil).letters.isEmpty)
        #expect(try message("[]").letters.isEmpty)
    }

    @Test func aLetterFromAStrangerIsNotCalledTheOwners() {
        let owner = LettersLine.summary([MessageLetter(mailId: "own-mail:1", sender: .owner)])
        let stranger = LettersLine.summary([MessageLetter(mailId: "own-mail:2", sender: .other)])
        #expect(!owner.isEmpty)
        #expect(owner != stranger)
    }

    @Test func aSavedConversationKeepsItsLetters() throws {
        let decoded = try message(#"[{"mailId":"own-mail:1","sender":"owner"}]"#)
        let again = try JSONDecoder().decode(ThreadMessage.self, from: JSONEncoder().encode(decoded))
        #expect(again.letters == decoded.letters)
    }
}
