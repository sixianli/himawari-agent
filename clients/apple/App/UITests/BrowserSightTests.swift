import XCTest

@MainActor
final class BrowserSightTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testASiteThatNeverAnsweredSaysSoAndTryingAgainBringsThePage() {
        let app = DemoApp.launch("next-21-browser-unanswered")
        let again = app.buttons["browser.sight.again"]
        XCTAssertTrue(again.waitForExistence(timeout: 10), "没回应的网站没有“再试一次”")
        XCTAssertTrue(app.staticTexts["等了 30 秒，重开过一次，它一直没回应。"].exists, "没写等了多久")
        XCTAssertFalse(app.buttons["browser.live.takeOver"].isEnabled, "还没有画面，却让人接手")
        attachScreenshot("browser-unanswered", app: app)
        again.tap()
        XCTAssertTrue(app.staticTexts["正在打开 fruit.example"].waitForExistence(timeout: 5), "点了再试，没写正在打开")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { app.buttons["browser.live.takeOver"].isEnabled }, "网页回来了，还是不能接手")
        XCTAssertFalse(again.exists, "网页回来了，“再试一次”还在")
    }

    func testAnOpeningPageCountsTheWaitAndARefusedOneKeepsItsPictureWithTheReason() {
        let counting = DemoApp.launch("motion-browser-opening")
        let waiting = counting.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "它还没回应，已等 [0-9]+ 秒")).firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 10), "没写已经等了几秒")
        let first = waiting.label
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { waiting.label != first }, "等的秒数不走")
        counting.terminate()
        let opening = DemoApp.launch("next-21-browser-opening")
        XCTAssertTrue(opening.staticTexts["正在打开 fruit.example"].waitForExistence(timeout: 10), "没写正在打开哪个网站")
        attachScreenshot("browser-opening", app: opening)
        XCTAssertFalse(opening.buttons["browser.sight.again"].exists, "还在打开，就让人再试")
        opening.terminate()
        let refused = DemoApp.launch("next-21-browser-refused")
        XCTAssertTrue(refused.staticTexts["browser.sight.refused"].waitForExistence(timeout: 10), "网站不让进，没有写出来")
        XCTAssertEqual(refused.staticTexts["browser.sight.refused"].label, "fruit.example 不让云端浏览器进")
        XCTAssertTrue(refused.buttons["browser.live.takeOver"].isEnabled, "画面还在，却不能接手")
        attachScreenshot("browser-refused", app: refused)
    }
}
