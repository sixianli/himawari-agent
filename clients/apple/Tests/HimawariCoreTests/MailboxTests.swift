import Foundation
import Testing
@testable import HimawariCore

@Suite struct MailboxTests {
    private func snapshot(_ payload: String) -> Data {
        Data(#"{"schemaVersion":"v2","kind":"snapshot","type":"mailbox","messageId":"m","payload":\#(payload)}"#.utf8)
    }

    private func at(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

    @Test func readsTheAddressTheOwnersMailboxesAndTheDomainExpiry() throws {
        let mailbox = try Mailbox.decode(snapshot(#"{"address":"himawari@siyi.win","paused":true,"domain":"siyi.win","domainExpiresAt":"2027-09-10T00:00:00.000Z","ownerMailboxes":[{"address":"andy@example.com"}],"signature":{"onBehalfOf":"Andy","line":"我是 AI，替Andy办事。"},"accounts":[{"site":"shop.example","address":"h1@siyi.win","closed":true,"passwordKept":false}],"generatedAt":"2026-12-22T06:00:00.000Z"}"#))
        #expect(mailbox.address == "himawari@siyi.win")
        #expect(mailbox.paused)
        #expect(mailbox.domain == "siyi.win")
        #expect(mailbox.domainExpiresAt == at("2027-09-10T00:00:00Z"))
        #expect(mailbox.ownerMailboxes.map(\.address) == ["andy@example.com"])
        #expect(mailbox.signature == Mailbox.Signature(onBehalfOf: "Andy", line: "我是 AI，替Andy办事。"))
        #expect(mailbox.accounts == [Mailbox.Account(site: "shop.example", address: "h1@siyi.win", closed: true, passwordKept: false)])
    }

    @Test func anExpiryNobodyCouldReadIsMissingInsteadOfGuessed() throws {
        let mailbox = try Mailbox.decode(snapshot(#"{"address":"himawari@siyi.win","paused":false,"domain":"siyi.win","domainExpiresAt":null,"ownerMailboxes":[],"signature":null,"generatedAt":"2026-12-22T06:00:00.000Z"}"#))
        #expect(mailbox.domainExpiresAt == nil)
        #expect(mailbox.ownerMailboxes.isEmpty)
        #expect(mailbox.signature == nil)
        #expect(mailbox.accounts == nil)
    }

    @Test func listsWhoEachMailIsFromAndWhereTheListGoesOn() throws {
        let page = try MailboxMails.decode(snapshot(#"{"mails":[{"mailId":"m-2","sender":"owner","from":"Andy <andy@example.com>","to":"himawari@siyi.win","subject":"Fwd: 报价","receivedAt":"2026-12-22T05:00:00.000Z"},{"mailId":"m-1","sender":"site","from":"noreply@shop.example","to":"h1@siyi.win","subject":null,"receivedAt":"2026-12-21T05:00:00.000Z"}],"more":"m-1"}"#))
        #expect(page.mails.map(\.mailId) == ["m-2", "m-1"])
        #expect(page.mails.map(\.sender) == [.owner, .site])
        #expect(page.mails[1].subject == nil)
        #expect(page.more == "m-1")
    }

    @Test func aSenderThisVersionDoesNotKnowCountsAsAStranger() throws {
        let page = try MailboxMails.decode(snapshot(#"{"mails":[{"mailId":"m-1","sender":"robot","from":null,"to":"himawari@siyi.win","subject":"hi","receivedAt":"2026-12-21T05:00:00.000Z"}],"more":null}"#))
        #expect(page.mails[0].sender == .other)
        #expect(page.more == nil)
    }

    @Test func aMailThatCouldNotBeDeliveredIsToldApartFromAStranger() throws {
        let page = try MailboxMails.decode(snapshot(#"{"mails":[{"mailId":"m-1","sender":"delivery","from":"发信服务","to":"himawari@siyi.win","subject":"没送到：Booking","receivedAt":"2026-12-21T05:00:00.000Z"}],"more":null}"#))
        #expect(page.mails[0].sender == .delivery)
    }

    @Test func opensALetterWithItsTextAndFiles() throws {
        let letter = try MailboxLetter.decode(snapshot(#"{"mailId":"m-1","sender":"other","from":"x@example.com","subject":"hi","receivedAt":"2026-12-21T05:00:00.000Z","to":"himawari@siyi.win","text":"第一行\n第二行","complete":false,"files":[{"name":"报价.pdf","bytes":2048}]}"#))
        #expect(letter.mail.mailId == "m-1")
        #expect(letter.mail.sender == .other)
        #expect(letter.mail.to == "himawari@siyi.win")
        #expect(letter.text == "第一行\n第二行")
        #expect(!letter.complete)
        #expect(letter.files == [MailboxLetter.File(name: "报价.pdf", bytes: 2048)])
    }

    @Test func aShortLetterStaysInOnePiece() {
        #expect(MailboxLetter.pieces("你好\n\n山田", limit: 20) == ["你好\n\n山田"])
        #expect(MailboxLetter.pieces("", limit: 20).isEmpty)
    }

    @Test func aLongLetterIsCutAtLineEndsWithoutLosingAnything() {
        #expect(MailboxLetter.pieces("aaaa\nbbbb\ncccc", limit: 9) == ["aaaa\nbbbb", "cccc"])
        #expect(MailboxLetter.pieces("aaaa\n\nbbbb", limit: 5) == ["aaaa\n", "bbbb"])
    }

    @Test func aLineLongerThanAPieceIsCutInsideTheLine() {
        #expect(MailboxLetter.pieces("abcdefg\nhi", limit: 3) == ["abc", "def", "g", "hi"])
    }
}
