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
        XCTAssertTrue(app.descendants(matching: .any)["正在打开 fruit.example"].firstMatch.waitForExistence(timeout: 5), "点了再试，没写正在打开")
        XCTAssertTrue(page.waitForExistence(timeout: 10), "网页回来了，没有画面")
        XCTAssertFalse(again.exists, "网页回来了，“再试一次”还在")
    }

    func testAnOpeningPageCountsTheWaitAndARefusedOneKeepsItsPictureWithTheReason() {
        let counting = DemoApp.launch("motion-browser-opening")
        let waiting = counting.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "还没回应，已等 [0-9]+ 秒")).firstMatch
        XCTAssertTrue(waiting.waitForExistence(timeout: 10), "没写已经等了几秒")
        let first = waiting.label
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { waiting.label != first }, "等的秒数不走")
        counting.terminate()
        let opening = DemoApp.launch("next-21-browser-opening")
        XCTAssertTrue(opening.descendants(matching: .any)["正在打开 fruit.example"].firstMatch.waitForExistence(timeout: 10), "没写正在打开哪个网站")
        let inTheMiddle = opening.descendants(matching: .any)["browser.sight.opening"].firstMatch
        XCTAssertTrue(inTheMiddle.waitForExistence(timeout: 5), "中间没有在等的样子")
        XCTAssertFalse(inTheMiddle.staticTexts["正在打开 fruit.example"].exists, "中间又写了一遍正在打开哪个网站")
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

    func testARefusedSiteOpensOnThePhoneItselfAndHimawariSeesItOnlyWhenAsked() {
        let app = DemoApp.launch("next-21-browser-refused")
        let open = app.buttons["browser.phone.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 10), "网站不让进，没有“用手机打开”")
        XCTAssertTrue(app.buttons["不用了"].exists, "没有“不用了”")
        open.tap()
        let page = app.webViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "点了用手机打开，没有网页")
        XCTAssertTrue(page.staticTexts["水果店 https://fruit.example/order"].waitForExistence(timeout: 10), "手机打开的不是同一个网址")
        XCTAssertTrue(app.descendants(matching: .any)["browser.phone.status"].firstMatch.label.contains("手机自己打开"), "没写是手机自己打开的")
        XCTAssertFalse(app.descendants(matching: .any)["browser.live.page"].firstMatch.exists, "手机自己打开以后，云端画面还在")
        let seen = app.staticTexts["browser.phone.seen"]
        XCTAssertEqual(seen.label, "Himawari 看不见这一页，也不能操作。")
        app.buttons["browser.phone.give"].tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { seen.label == "这一页的文字已经给它了。" }, "给它看了，没有说：\(seen.label)")
        XCTAssertFalse(app.buttons["browser.phone.give"].exists, "已经给它了，按钮还在")
        app.buttons["browser.live.more"].firstMatch.tap()
        app.buttons["换回云端浏览器"].tap()
        XCTAssertTrue(app.staticTexts["browser.sight.refused"].waitForExistence(timeout: 10), "换不回云端浏览器")
    }

    func testASiteThatNeverAnsweredCanBeOpenedOnThePhoneAndAnOrdinaryPageOffersItInTheMenu() {
        let silent = DemoApp.launch("next-21-browser-unanswered")
        let open = silent.buttons["browser.phone.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 10), "没回应的网站没有“用手机打开”")
        open.tap()
        XCTAssertTrue(silent.webViews.firstMatch.waitForExistence(timeout: 10), "点了用手机打开，没有网页")
        silent.terminate()
        let working = DemoApp.launch("next-22-browser-working")
        XCTAssertTrue(working.descendants(matching: .any)["browser.live.page"].firstMatch.waitForExistence(timeout: 10), "没有网页画面")
        XCTAssertFalse(working.buttons["browser.phone.open"].exists, "网页好好的，却劝人换手机打开")
        working.buttons["browser.live.more"].firstMatch.tap()
        XCTAssertTrue(working.buttons["用手机打开"].waitForExistence(timeout: 5), "菜单里没有“用手机打开”")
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
        let close = app.buttons["browser.live.close"].firstMatch
        XCTAssertEqual(more.frame.height, close.frame.height, accuracy: 1, "左右两个圆按钮不一样大")
        XCTAssertEqual(more.frame.midY, close.frame.midY, accuracy: 1, "左右两个圆按钮不在一条线上")
        more.tap()
        XCTAssertTrue(app.buttons["重新打开"].waitForExistence(timeout: 5), "菜单里没有重新打开")
        app.buttons["换成电脑版"].tap()
        XCTAssertTrue(app.buttons["换成电脑版"].waitForNonExistence(timeout: 5), "点了以后菜单没收起")
        more.tap()
        XCTAssertTrue(app.buttons["换回手机版"].waitForExistence(timeout: 5), "换成电脑版以后，换不回来")
    }

    func testDraggingASmallSliderMovesItAsFarAsTheFingerAndDraggingBesideItMovesNothing() throws {
        let app = DemoApp.launch("next-21-browser-slider")
        let page = app.descendants(matching: .any)["browser.live.page"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "没有网页画面")
        let row = SliderRow(page: page)
        let before = try XCTUnwrap(row.knob(), "画面里找不到滑块")
        attachScreenshot("browser-slider-before", app: app)

        row.drag(from: before + 30, by: 60)
        attachScreenshot("browser-slider-dragged-beside", app: app)
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.driving"].firstMatch.exists, "手指碰了网页，还不归你")
        XCTAssertEqual(try XCTUnwrap(row.knob()), before, accuracy: 1, "从滑块旁边的空白处拖，滑块却动了")

        row.drag(from: before, by: 60)
        attachScreenshot("browser-slider-dragged", app: app)
        XCTAssertEqual(try XCTUnwrap(row.knob()) - before, 60, accuracy: 4, "手指按住滑块走了 60 点，滑块没跟着走 60 点")
    }
}

@MainActor
private struct SliderRow {
    let page: XCUIElement
    private let frame: CGRect
    private let y: CGFloat

    init(page: XCUIElement) {
        self.page = page
        frame = page.frame
        y = frame.height / 2 + (485 - 360) * frame.width / 1280
    }

    func drag(from x: CGFloat, by distance: CGFloat) {
        let start = page.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: distance, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.2)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
    }

    func knob() -> CGFloat? {
        guard let image = page.screenshot().image.cgImage else { return nil }
        let scale = CGFloat(image.width) / frame.width
        let onePixel = 1
        let line = CGRect(x: 0, y: (y * scale).rounded(), width: CGFloat(image.width), height: CGFloat(onePixel))
        var pixels = [UInt8](repeating: 0, count: image.width)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let row = image.cropping(to: line),
                  let context = CGContext(data: buffer.baseAddress, width: row.width, height: onePixel, bitsPerComponent: 8, bytesPerRow: row.width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
            else { return false }
            context.draw(row, in: CGRect(x: 0, y: 0, width: row.width, height: onePixel))
            return true
        }
        let dark = pixels.indices.filter { pixels[$0] < 90 }
        guard drawn, let first = dark.first, let last = dark.last, CGFloat(last - first) / scale < frame.width / 20 else { return nil }
        return CGFloat(first + last) / 2 / scale
    }
}
