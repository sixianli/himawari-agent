import Foundation
import XCTest
@testable import HimawariManage

private actor MailboxServer: DeviceTransport {
    private(set) var sent: [[String: JSONValue]] = []
    private(set) var confirmed: [String] = []
    private var paused = false
    private var installed = true
    private var refusesChanges = false
    private var letterFailures = 0
    private var signedFor = "Andy"
    private var accountClosed = false

    func set(installed: Bool = true, refusesChanges: Bool = false, letterFailures: Int = 0) {
        self.installed = installed
        self.refusesChanges = refusesChanges
        self.letterFailures = letterFailures
    }

    func payloads(of type: String) -> [JSONValue?] {
        sent.filter { $0["type"] == .string(type) }.map { $0["payload"] }
    }

    nonisolated func post(path: String, json: Data, nonce: String?, confirm: ConfirmPrompt?) async throws -> DeviceResponse {
        if path == ManageGateway.challengePath {
            return DeviceResponse(status: 201, body: Data(#"{"challenge":"c","expiresAt":"2026-12-22T00:00:30.000Z"}"#.utf8))
        }
        let body = try JSONDecoder().decode([String: JSONValue].self, from: json)
        return await answer(body, confirm: confirm?.reason)
    }

    private func answer(_ body: [String: JSONValue], confirm: String?) -> DeviceResponse {
        sent.append(body)
        if let confirm { confirmed.append(confirm) }
        guard installed else { return DeviceResponse(status: 501, body: Data("{}".utf8)) }
        switch body["type"] {
        case .string("mailbox.read"):
            return payload(#"{"address":"himawari@siyi.win","paused":\#(paused),"domain":"siyi.win","domainExpiresAt":null,"ownerMailboxes":[{"address":"andy@example.com"}],"signature":{"onBehalfOf":"\#(signedFor)","line":"line for \#(signedFor)"},"accounts":[{"site":"shop.example","address":"a1@siyi.win","closed":\#(accountClosed),"passwordKept":true}],"generatedAt":"2026-12-22T06:00:00.000Z"}"#)
        case .string("mailbox.mails.read"):
            guard case let .object(asked)? = body["payload"] else { return payload("{}") }
            if asked["direction"] == .string("sent") { return payload(#"{"mails":[\#(mail("s-1"))],"more":null}"#) }
            guard asked["before"] == .string("m-2") else {
                return payload(#"{"mails":[\#(mail("m-3")),\#(mail("m-2"))],"more":"m-2"}"#)
            }
            return payload(#"{"mails":[\#(mail("m-2")),\#(mail("m-1"))],"more":null}"#)
        case .string("mailbox.mail.read"):
            if letterFailures > 0 {
                letterFailures -= 1
                return DeviceResponse(status: 500, body: Data("{}".utf8))
            }
            return payload(#"{"mailId":"m-3","sender":"other","from":"x@example.com","subject":"hi","receivedAt":"2026-12-21T05:00:00.000Z","to":"himawari@siyi.win","text":"hello","complete":true,"files":[]}"#)
        case .string("mailbox.change"):
            if refusesChanges { return DeviceResponse(status: 409, body: Data("{}".utf8)) }
            if case let .object(asked)? = body["payload"] { paused = asked["action"] == .string("pause") }
            return DeviceResponse(status: 200, body: Data(#"{"type":"command.accepted"}"#.utf8))
        case .string("mailbox.signature.change"):
            if refusesChanges { return DeviceResponse(status: 409, body: Data("{}".utf8)) }
            if case let .object(asked)? = body["payload"], case let .string(name)? = asked["onBehalfOf"] { signedFor = name } else { signedFor = "Andy" }
            return DeviceResponse(status: 200, body: Data(#"{"type":"command.accepted"}"#.utf8))
        case .string("mailbox.address.change"):
            if refusesChanges { return DeviceResponse(status: 409, body: Data("{}".utf8)) }
            if case let .object(asked)? = body["payload"] { accountClosed = asked["action"] == .string("close") }
            return DeviceResponse(status: 200, body: Data(#"{"type":"command.accepted"}"#.utf8))
        default:
            return DeviceResponse(status: 400, body: Data("{}".utf8))
        }
    }

    private func mail(_ id: String) -> String {
        #"{"mailId":"\#(id)","sender":"site","from":null,"to":"himawari@siyi.win","subject":"\#(id)","receivedAt":"2026-12-21T05:00:00.000Z"}"#
    }

    private func payload(_ json: String) -> DeviceResponse {
        DeviceResponse(status: 200, body: Data(#"{"payload":\#(json)}"#.utf8))
    }
}

@MainActor
final class MailboxStoreTests: XCTestCase {
    private func store(_ server: MailboxServer) -> MailboxStore {
        MailboxStore(gateway: ManageGateway(transport: server, makeIdentifier: { "0123456789abcdef0123" }))
    }

    func testAServerWithoutAMailboxHidesTheEntry() async {
        let server = MailboxServer()
        await server.set(installed: false)
        let mailbox = store(server)
        await mailbox.load()
        XCTAssertEqual(mailbox.phase, .unsupported)
        XCTAssertNil(mailbox.mailbox)
    }

    func testTurningTheMailboxOffAsksTheServerAndShowsWhatItAnswers() async {
        let server = MailboxServer()
        let mailbox = store(server)
        await mailbox.load()
        XCTAssertEqual(mailbox.phase, .loaded)
        XCTAssertEqual(mailbox.mailbox?.paused, false)
        await mailbox.setPaused(true)
        XCTAssertEqual(mailbox.mailbox?.paused, true)
        await mailbox.setPaused(false)
        XCTAssertEqual(mailbox.mailbox?.paused, false)
        let changes = await server.payloads(of: "mailbox.change")
        XCTAssertEqual(changes, [["action": "pause"], ["action": "resume"]])
        XCTAssertFalse(mailbox.failedChange)
    }

    func testARefusedChangeGoesBackToWhatItWasAndSaysSo() async {
        let server = MailboxServer()
        await server.set(refusesChanges: true)
        let mailbox = store(server)
        await mailbox.load()
        await mailbox.setPaused(true)
        XCTAssertEqual(mailbox.mailbox?.paused, false)
        XCTAssertTrue(mailbox.failedChange)
    }

    func testEarlierMailIsAddedOnceBelowWhatIsShown() async {
        let mailbox = store(MailboxServer())
        await mailbox.loadMails(.received)
        XCTAssertEqual(mailbox.listing(.received).mails.map(\.mailId), ["m-3", "m-2"])
        XCTAssertEqual(mailbox.listing(.received).more, "m-2")
        await mailbox.loadMoreMails(.received)
        XCTAssertEqual(mailbox.listing(.received).mails.map(\.mailId), ["m-3", "m-2", "m-1"])
        XCTAssertNil(mailbox.listing(.received).more)
    }

    func testSentAndReceivedMailAreKeptApart() async {
        let mailbox = store(MailboxServer())
        await mailbox.loadMails(.received)
        await mailbox.loadMails(.sent)
        XCTAssertEqual(mailbox.listing(.sent).mails.map(\.mailId), ["s-1"])
        XCTAssertEqual(mailbox.listing(.received).mails.map(\.mailId), ["m-3", "m-2"])
    }

    func testTheNameUnderAMailChangesAndAnEmptyOneGoesBackToTheUsualName() async throws {
        let server = MailboxServer()
        let mailbox = store(server)
        await mailbox.load()
        XCTAssertEqual(mailbox.mailbox?.signature?.onBehalfOf, "Andy")
        try await mailbox.setOnBehalfOf(" A. Li ")
        XCTAssertEqual(mailbox.mailbox?.signature?.onBehalfOf, "A. Li")
        try await mailbox.setOnBehalfOf("  ")
        XCTAssertEqual(mailbox.mailbox?.signature?.onBehalfOf, "Andy")
        let changes = await server.payloads(of: "mailbox.signature.change")
        XCTAssertEqual(changes, [["onBehalfOf": "A. Li"], ["onBehalfOf": .null]])
    }

    func testClosingTheAddressOfOneWebsiteAsksTheServerAndARefusalPutsItBack() async {
        let server = MailboxServer()
        let mailbox = store(server)
        await mailbox.load()
        XCTAssertEqual(mailbox.account("a1@siyi.win")?.closed, false)
        await mailbox.setAccountClosed("a1@siyi.win", true)
        XCTAssertEqual(mailbox.account("a1@siyi.win")?.closed, true)
        await mailbox.setAccountClosed("a1@siyi.win", true)
        await mailbox.setAccountClosed("unknown@siyi.win", true)
        let changes = await server.payloads(of: "mailbox.address.change")
        XCTAssertEqual(changes, [["address": "a1@siyi.win", "action": "close"]])
        XCTAssertFalse(mailbox.failedChange)
        await server.set(refusesChanges: true)
        await mailbox.setAccountClosed("a1@siyi.win", false)
        XCTAssertEqual(mailbox.account("a1@siyi.win")?.closed, true)
        XCTAssertTrue(mailbox.failedChange)
    }

    func testARefusedNameKeepsTheOldOne() async {
        let server = MailboxServer()
        let mailbox = store(server)
        await mailbox.load()
        await server.set(refusesChanges: true)
        do {
            try await mailbox.setOnBehalfOf("A. Li")
            XCTFail("a refused name was taken")
        } catch {}
        XCTAssertEqual(mailbox.mailbox?.signature?.onBehalfOf, "Andy")
    }

    func testALetterThatFailedToOpenCanBeTriedAgain() async {
        let server = MailboxServer()
        await server.set(letterFailures: 1)
        let mailbox = store(server)
        await mailbox.loadLetter("m-3")
        XCTAssertEqual(mailbox.letter("m-3"), .failed)
        await mailbox.loadLetter("m-3")
        guard case let .loaded(letter) = mailbox.letter("m-3") else { return XCTFail("the letter did not open") }
        XCTAssertEqual(letter.text, "hello")
    }
}
