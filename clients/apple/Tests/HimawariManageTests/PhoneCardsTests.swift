import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

@MainActor
final class PhoneCardsTests: XCTestCase {
    private let callId = "phone-call-demo"

    private func loaded(later: Bool = false) async throws -> (PhoneCards, PhoneCard) {
        let cards = PhoneCards.demo(callId, overMonth: false, callsLater: later)
        await cards.load(callId)
        return (cards, try XCTUnwrap(cards.cards[callId]))
    }

    func testTheTimesShownAreTheShopsWhereverThePhoneIs() async throws {
        let (_, card) = try await loaded()
        let draft = PhoneCardDraft(card, now: Date())
        XCTAssertEqual(draft.days.map(\.earliest), [ISO8601DateFormatter().date(from: "2027-01-16T09:00:00Z")])
        XCTAssertEqual(draft.change?.times, card.agreeTo?.times)
        XCTAssertNil(draft.change?.callAt)
    }

    func testWhatTheOwnerChangesIsWhatIsSentAndShownAfterwards() async throws {
        let (cards, card) = try await loaded()
        var draft = PhoneCardDraft(card, now: Date())
        draft.days[0].latest += 90 * 60
        draft.telling[0].on = false
        draft.tries = 1
        let change = try XCTUnwrap(draft.change)
        XCTAssertEqual(change.payload(of: card)["times"], .array([.object(["date": .string("2027-01-16"), "earliest": .string("18:00"), "latest": .string("21:00")])]))
        XCTAssertEqual(change.payload(of: card)["revision"], .number(1))
        let saved = await cards.change(card, change)
        XCTAssertTrue(saved)
        let shown = try XCTUnwrap(cards.cards[callId])
        XCTAssertEqual(shown.agreeTo?.times.map(\.latest), ["21:00"])
        XCTAssertEqual(shown.alsoTell, [])
        XCTAssertEqual(shown.tries, 1)
    }

    func testADayThatEndsBeforeItStartsOrNoDayAtAllCannotBeSaved() async throws {
        let (_, card) = try await loaded()
        var backwards = PhoneCardDraft(card, now: Date())
        backwards.days[0].latest = backwards.days[0].earliest.addingTimeInterval(-60)
        XCTAssertNil(backwards.change)
        var none = PhoneCardDraft(card, now: Date())
        none.days = []
        XCTAssertNil(none.change)
    }

    func testOnlyACallThatStartsRightAwayOpensTheCallScreen() async throws {
        let (now, _) = try await loaded()
        XCTAssertEqual(now.callingNow(callId), PhoneCallOpening(callId: callId, shop: "鮨みなと"))
        XCTAssertNil(now.callingNow(nil))
        let (later, _) = try await loaded(later: true)
        XCTAssertNil(later.callingNow(callId))
    }

    func testAChangeTheServerRefusesIsNotCalledSaved() async throws {
        let (_, card) = try await loaded()
        let refusing = PhoneCards(read: { _ in card }, send: { _, _ in throw ManageGatewayError.rejected(status: 409, code: "PORT_CONFLICT") })
        let change = try XCTUnwrap(PhoneCardDraft(card, now: Date()).change)
        let saved = await refusing.change(card, change)
        XCTAssertFalse(saved)
        XCTAssertEqual(refusing.changing, [])
    }

    func testACardThatIsGoneIsNoLongerShown() async throws {
        let (_, card) = try await loaded()
        var there = true
        let cards = PhoneCards(read: { _ in
            guard there else { throw ManageGatewayError.rejected(status: 404, code: "PORT_NOT_FOUND") }
            return card
        }, send: { _, _ in })
        await cards.load(callId)
        XCTAssertNotNil(cards.cards[callId])
        there = false
        await cards.load(callId)
        XCTAssertNil(cards.cards[callId])
    }
}
