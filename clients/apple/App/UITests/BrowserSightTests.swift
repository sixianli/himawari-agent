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

    func testDraggingASmallSliderMovesItAsFarAsTheFingerAndDraggingBesideItMovesNothing() throws {
        let app = DemoApp.launch("next-21-browser-slider")
        let takeOver = app.buttons["browser.live.takeOver"]
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { takeOver.exists && takeOver.isEnabled }, "网页有画面了，还是不能接手")
        takeOver.tap()
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.driving"].waitForExistence(timeout: 5), "点了“我来”，没有变成你在操作")
        let page = app.descendants(matching: .any)["browser.live.page"]
        XCTAssertTrue(page.waitForExistence(timeout: 5), "接手后没有网页画面")
        let row = SliderRow(page: page)
        let before = try XCTUnwrap(row.knob(), "画面里找不到滑块")
        attachScreenshot("browser-slider-before", app: app)

        row.drag(from: before + 30, by: 60)
        attachScreenshot("browser-slider-dragged-beside", app: app)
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
