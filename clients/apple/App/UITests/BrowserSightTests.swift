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
        attachScreenshot("browser-unanswered", app: app)
        let page = app.descendants(matching: .any)["browser.live.page"].firstMatch
        XCTAssertFalse(page.exists, "网站没打开，却有一块画面")
        again.tap()
        XCTAssertTrue(app.staticTexts["正在打开 fruit.example"].waitForExistence(timeout: 5), "点了再试，没写正在打开")
        XCTAssertTrue(page.waitForExistence(timeout: 10), "网页回来了，没有画面")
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
        attachScreenshot("browser-refused", app: refused)
        XCTAssertTrue(refused.descendants(matching: .any)["browser.live.page"].firstMatch.exists, "网站不让进，画面也没了")
        XCTAssertFalse(refused.buttons["browser.live.giveBack"].exists, "没碰过网页，却写着它停手了")
    }

    func testTouchingThePageTakesItAndLettingHimawariGoOnGivesItBack() {
        let app = DemoApp.launch("next-22-browser-working")
        let page = app.descendants(matching: .any)["browser.live.page"].firstMatch
        let watching = app.descendants(matching: .any)["browser.live.watching"].firstMatch
        let driving = app.descendants(matching: .any)["browser.live.driving"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "没有网页画面")
        XCTAssertTrue(watching.label.contains("Himawari 在操作"), "没写谁在操作：\(watching.label)")
        XCTAssertFalse(app.buttons["browser.live.giveBack"].exists, "没碰过网页，却让人还回去")
        XCTAssertFalse(app.buttons["我来接手"].exists, "还要先点按钮才能碰网页")
        attachScreenshot("browser-working", app: app)
        page.tap()
        XCTAssertTrue(driving.waitForExistence(timeout: 5), "点了网页，还不归你")
        XCTAssertTrue(app.staticTexts["我停手了，看不见你在做什么。"].waitForExistence(timeout: 5), "没说它停手了")
        attachScreenshot("browser-yours", app: app)
        app.buttons["browser.live.giveBack"].tap()
        XCTAssertTrue(watching.waitForExistence(timeout: 5), "点了“让它继续”，还是你在操作")
        XCTAssertFalse(app.buttons["browser.live.giveBack"].exists, "还回去了，按钮还在")
    }

    func testTheMenuTurnsThePageIntoTheComputerVersionAndBack() {
        let app = DemoApp.launch("next-22-browser-working")
        let more = app.buttons["browser.live.more"].firstMatch
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.page"].firstMatch.waitForExistence(timeout: 10), "没有网页画面")
        more.tap()
        XCTAssertTrue(app.buttons["重新打开"].waitForExistence(timeout: 5), "菜单里没有重新打开")
        app.buttons["换成电脑版"].tap()
        XCTAssertTrue(app.buttons["换成电脑版"].waitForNonExistence(timeout: 5), "点了以后菜单没收起")
        more.tap()
        XCTAssertTrue(app.buttons["换回手机版"].waitForExistence(timeout: 5), "换成电脑版以后，换不回来")
    }
}
