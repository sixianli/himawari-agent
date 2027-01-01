import XCTest

@MainActor
final class ChatDrawingsTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testAPictureIsDrawnInTheAnswerMovesUnderTheFingerAndKeepsItsStateWhenEnlarged() {
        let app = DemoApp.launch("next-32-chat-drawings")
        let moon = app.descendants(matching: .any)["chat.drawing.drawn-moon"]
        let drawn = Self.scrollUp(app, to: moon)
        if !drawn { shoot("drawing-not-found") }
        XCTAssertTrue(drawn, "the picture is not drawn in the answer that refers to it")
        let slider = app.sliders["拖动月亮"]
        XCTAssertTrue(slider.waitForExistence(timeout: 15), "the page inside the answer did not open")
        XCTAssertTrue(app.staticTexts["蛾眉月"].waitForExistence(timeout: 5), "the picture does not show its first state")
        shoot("drawing-in-the-answer")
        XCTAssertFalse(app.descendants(matching: .any)["chat.file.drawn-moon"].exists, "the drawn file is shown a second time as a card")
        XCTAssertFalse(app.staticTexts["连上网了"].exists, "the picture reached the network")

        let before = moon.frame
        slider.coordinate(withNormalizedOffset: CGVector(dx: 0.17, dy: 0.5)).press(forDuration: 0.05, thenDragTo: slider.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["满月"].waitForExistence(timeout: 5), "dragging inside the picture did not move the moon")
        XCTAssertEqual(moon.frame.minX, before.minX, accuracy: 1, "dragging inside the picture pulled the message sideways")
        XCTAssertFalse(app.descendants(matching: .any)["chat.lift.bubble"].exists, "dragging inside the picture opened the message menu")
        shoot("drawing-after-dragging")

        app.buttons["chat.drawing.zoom.drawn-moon"].tap()
        let close = app.buttons["chat.drawing.close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5), "the picture did not open full screen")
        XCTAssertTrue(app.staticTexts["满月"].waitForExistence(timeout: 5), "the picture started over when it was enlarged")
        shoot("drawing-full-screen")
        close.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !close.exists && app.staticTexts["满月"].exists }, "the picture is gone or started over after closing")
    }

    func testAVectorPictureIsDrawnWholeAcrossTheAnswer() {
        let app = DemoApp.launch("next-32-chat-drawings")
        let bars = app.descendants(matching: .any)["chat.drawing.drawn-bars"]
        XCTAssertTrue(Self.scrollUp(app, to: bars), "the vector picture is not drawn")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { abs(bars.frame.height / bars.frame.width - 380.0 / 680.0) < 0.05 }, "the picture is cut or stretched: \(bars.frame)")
        XCTAssertFalse(app.descendants(matching: .any)["chat.file.drawn-bars"].exists, "the drawn file is shown a second time as a card")
        shoot("drawing-vector")
    }

    func testAFileOnlyHandedOverStaysACardAndAPictureThatShowsNothingBecomesOne() {
        let app = DemoApp.launch("next-32-chat-drawings")
        XCTAssertTrue(app.descendants(matching: .any)["chat.file.drawn-nothing"].waitForExistence(timeout: 20), "a page that draws nothing left a blank instead of its file card")
        XCTAssertFalse(app.descendants(matching: .any)["chat.drawing.drawn-nothing"].exists, "the blank picture is still there")
        shoot("drawing-blank-becomes-card")
        let handed = app.descendants(matching: .any)["chat.file.handed-moon"]
        XCTAssertTrue(Self.scrollUp(app, to: handed), "the file that was only handed over has no card")
        XCTAssertFalse(app.descendants(matching: .any)["chat.drawing.handed-moon"].exists, "a file nobody asked to see was drawn in the answer")
        shoot("drawing-handed-file-stays-card")
    }

    func testManyMovingPicturesKeepTheChatScrolling() {
        var readings: [String] = []
        for alive in [1, 3] {
            let app = DemoApp.launch("next-32-chat-many-drawings", arguments: ["-HimawariDrawingsAlive", "\(alive)"])
            let meter = app.staticTexts["drawing.meter"]
            XCTAssertTrue(meter.waitForExistence(timeout: 20))
            XCTAssertTrue(DemoApp.waitUntil(timeout: 20) { !meter.label.contains("pages=0") }, "no picture ever came alive")
            let chat = app.collectionViews.firstMatch
            for _ in 0..<4 {
                chat.swipeDown(velocity: .default)
                _ = DemoApp.waitUntil(timeout: 3) { false }
            }
            readings.append("alive=\(alive) up: \(meter.label)")
            XCTAssertLessThanOrEqual(Self.livePages(meter), alive, "more pages stay alive than allowed: \(meter.label)")
            shoot("drawings-alive-\(alive)-up")
            for _ in 0..<4 { chat.swipeUp(velocity: .fast) }
            _ = DemoApp.waitUntil(timeout: 3) { false }
            XCTAssertTrue(DemoApp.waitUntil(timeout: 20) { app.activityIndicators.count == 0 }, "a picture on screen never got past its spinner")
            readings.append("alive=\(alive) down: \(meter.label)")
            XCTAssertLessThanOrEqual(Self.livePages(meter), alive, "more pages stay alive than allowed: \(meter.label)")
            shoot("drawings-alive-\(alive)-down")
            if alive == 1 { opensEveryPictureOnScreen(app) }
            app.terminate()
        }
        let told = XCTAttachment(string: readings.joined(separator: "\n"))
        told.name = "drawing-meter"
        told.lifetime = .keepAlways
        add(told)
        print("DRAWING_METER\n" + readings.joined(separator: "\n"))
    }

    private func opensEveryPictureOnScreen(_ app: XCUIApplication) {
        let chat = app.collectionViews.firstMatch
        chat.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).press(forDuration: 0.05, thenDragTo: chat.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        XCTAssertTrue(DemoApp.waitUntil(timeout: 20) { app.activityIndicators.count == 0 }, "a picture on screen never got past its spinner")
        let zooms = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.drawing.zoom."))
        let names = zooms.allElementsBoundByIndex.filter(\.isHittable).map(\.identifier)
        XCTAssertGreaterThan(names.count, 1, "only \(names) can be enlarged, so none of them is a still one")
        for name in names {
            app.buttons[name].tap()
            let close = app.buttons["chat.drawing.close"]
            XCTAssertTrue(close.waitForExistence(timeout: 10), "\(name) opened nothing")
            XCTAssertTrue(DemoApp.waitUntil(timeout: 30) { !app.descendants(matching: .any)["chat.drawing.opening"].exists && Self.showsAPicture() }, "\(name) is empty in full screen")
            shoot("full-screen-" + name.replacingOccurrences(of: ".", with: "-"))
            close.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { !close.exists }, "the full screen did not close")
        }
    }

    private static func showsAPicture() -> Bool {
        guard let screen = XCUIScreen.main.screenshot().image.cgImage,
              let middle = screen.cropping(to: CGRect(x: screen.width / 4, y: screen.height / 6, width: screen.width / 2, height: screen.height / 6))
        else { return false }
        let side = 24
        var shades = [UInt8](repeating: 0, count: side * side)
        let drawn = shades.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(data: buffer.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
            context.draw(middle, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        return drawn && Int(shades.max() ?? 0) - Int(shades.min() ?? 0) > 20
    }

    private static func livePages(_ meter: XCUIElement) -> Int {
        meter.label.firstMatch(of: /pages=(\d+)/).flatMap { Int($0.1) } ?? .max
    }

    private static func scrollUp(_ app: XCUIApplication, to target: XCUIElement) -> Bool {
        let chat = app.collectionViews.firstMatch
        for _ in 0..<12 {
            if target.exists, target.frame.minY > app.frame.minY + 90 { return true }
            chat.swipeDown(velocity: .slow)
        }
        return target.exists
    }

    private func shoot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }
}
