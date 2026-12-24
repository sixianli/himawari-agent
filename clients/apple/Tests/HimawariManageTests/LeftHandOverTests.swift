import Foundation
import HimawariCore
import XCTest
@testable import HimawariManage

@MainActor
final class LeftHandOverTests: XCTestCase {
    private func card(_ id: String, run: String, browser: String?, at: String = "2026-12-22T04:10:00.000Z") throws -> PendingApproval {
        let handOver = browser.map { #","handOver":{"browser":"\#($0)","spot":"e7"}"# } ?? ""
        let json = #"""
        {"approvalRequestId":"\#(id)","revision":1,"status":"pending","semanticSnapshotHash":"h","finalRisk":"low","recentAuthenticationRequired":false,
         "requestedAt":"\#(at)","expiresAt":"9999-12-31T23:59:59.999Z","decidedAt":null,
         "display":{"displayTitle":"购物车放好了，等你付款","bodyPreview":"付款要你本人点","askedBecause":{"kind":"rule"},"origin":null\#(handOver)},
         "intent":{"capabilityRef":"owner.browser.public","operation":"hand_over","threadId":"thread","runId":"\#(run)"}}
        """#
        return try JSONDecoder().decode(PendingApproval.self, from: Data(json.utf8))
    }

    func testGivingBackAnswersTheVeryCardThatWasOpenedNotAnotherOneOfTheSameRound() throws {
        let cards = [try card("first", run: "run", browser: "public"), try card("second", run: "run", browser: "public")]
        let opening = try XCTUnwrap(BrowserLiveOpening(takingOver: cards[1]))
        XCTAssertEqual(opening.card, "second")
        XCTAssertEqual(opening.spot, "e7")
        XCTAssertTrue(opening.takeOver)
        XCTAssertEqual(DeviceActionsModel.handOver(for: opening, in: cards)?.id, "second")
        XCTAssertNil(DeviceActionsModel.handOver(for: opening, in: [cards[0]]))
    }

    func testTakingOverFromTheLivePictureAnswersTheLastCardThatRoundLeft() throws {
        let cards = [try card("step", run: "run", browser: nil), try card("cart", run: "run", browser: "public", at: "2026-12-22T04:12:00.000Z"), try card("mine", run: "run", browser: "public")]
        let opening = BrowserLiveOpening(threadId: "thread", runId: "run", takeOver: false)
        XCTAssertEqual(DeviceActionsModel.handOver(for: opening, in: cards)?.id, "cart")
        let other = BrowserLiveOpening(threadId: "thread", runId: "elsewhere", takeOver: false)
        XCTAssertNil(DeviceActionsModel.handOver(for: other, in: cards))
        XCTAssertNil(BrowserLiveOpening(takingOver: cards[0]))
    }
}
