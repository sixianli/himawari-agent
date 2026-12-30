import XCTest

@MainActor
final class PhoneAppTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheCardBeforeUsingThePhoneSaysHowLongAndOffersThreeAnswers() throws {
        let app = DemoApp.launch("next-27-chat-phone-app-card")
        XCTAssertTrue(app.buttons["threeAnswers.confirm"].waitForExistence(timeout: 10), "the card does not ask")
        XCTAssertEqual(app.buttons["threeAnswers.confirm"].label, "只这一次")
        XCTAssertEqual(app.buttons["threeAnswers.always"].label, "以后都行")
        XCTAssertEqual(app.buttons["threeAnswers.decline"].label, "不用")
        let told = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "约 1 分钟", "手机先别用"))
        XCTAssertTrue(told.firstMatch.exists, "the card does not say how long the phone is taken")
        attachScreenshot("phone-app-card", app: app)
    }

    func testTheLockScreenCardStopsOnlyAnErrandThatIsStillOn() throws {
        let app = DemoApp.launch("next-27-phone-app-lock-screen")
        let words = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "在用手机", "0:24"))
        XCTAssertTrue(words.firstMatch.waitForExistence(timeout: 10), "the card does not say the phone is in use and for how long")
        XCTAssertEqual(app.buttons.matching(identifier: "errand.card.stop").count, 1, "an errand that is over still offers to stop, or one that is on does not")
        attachScreenshot("phone-app-lock-screen", app: app)
    }
}
