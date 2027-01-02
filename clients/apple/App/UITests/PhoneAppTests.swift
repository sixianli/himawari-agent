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

    func testTheLockScreenCardSaysTheStepAndWhenThePhoneIsYoursAgain() throws {
        let app = DemoApp.launch("next-27-phone-app-lock-screen")
        for (title, line) in [("正在看屏幕，先别碰手机", "正在找 5 块以下的美式"), ("好了，手机还给你", "乙店冰美式"), ("该你了，点付款", "4.3 元，到店自取"), ("停下了，手机还给你", "板子断开了"), ("屏幕共享着，没在看", "不用再点共享")] {
            let words = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", title, line))
            XCTAssertTrue(words.firstMatch.waitForExistence(timeout: 10), "the card does not say \(title) with \(line)")
        }
        XCTAssertEqual(app.buttons.matching(identifier: "errand.card.stop").count, 2, "only an errand under way and a screen still shared can be stopped")
        attachScreenshot("phone-app-lock-screen", app: app)
    }

    func testTheIslandSaysTheStepWhileAnotherAppIsInFrontAndThenThatThePhoneIsYours() throws {
        let app = DemoApp.launch("next-27-phone-app-at-work")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "正在找 5 块以下的美式")).firstMatch.waitForExistence(timeout: 15), "the chat does not say the step")
        attachScreenshot("phone-app-at-work", app: app)
        let opened = app.staticTexts["errand.card.opened"]
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { opened.exists && opened.label != "waiting" }, "nobody knows whether the card opened")
        XCTAssertEqual(opened.label, "shown", "the card did not open")
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for (titles, line, name) in [(["先别碰", "Hands off"], "正在找 5 块以下的美式", "working"), (["好了", "Done"], "乙店冰美式", "done"), (["没在看", "ot watching"], "", "resting")] {
            let inEitherLanguage = NSCompoundPredicate(orPredicateWithSubpredicates: titles.map { NSPredicate(format: "label CONTAINS %@", $0) })
            let words = NSCompoundPredicate(andPredicateWithSubpredicates: [inEitherLanguage, line.isEmpty ? NSPredicate(value: true) : NSPredicate(format: "label CONTAINS %@", line)])
            let said = springboard.descendants(matching: .any).matching(words).firstMatch.waitForExistence(timeout: 20)
            attachScreenshot("phone-app-island-\(name)", app: springboard)
            if !said { print("UI_ISLAND_TREE " + springboard.debugDescription.replacingOccurrences(of: "\n", with: " | ")) }
            XCTAssertTrue(said, "the island does not say \(titles[0]) with \(line)")
        }
    }

    func testTheIslandStillSaysTheStepWhenSomethingElseIsOnItToo() throws {
        let app = DemoApp.launch("next-27-phone-app-beside-another")
        let opened = app.staticTexts["errand.card.opened"]
        XCTAssertTrue(DemoApp.waitUntil(timeout: 15) { opened.exists && opened.label != "waiting" }, "nobody knows whether the card opened")
        XCTAssertEqual(opened.label, "shown", "the card did not open")
        XCUIDevice.shared.press(.home)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for (starts, line, name) in [(["1步 · ", "#1 · "], "正在找 5 块以下的美式", "working"), (["该你 · ", "You · "], "乙店冰美式", "yours")] {
            let inEitherLanguage = NSCompoundPredicate(orPredicateWithSubpredicates: starts.map { NSPredicate(format: "label CONTAINS %@", $0) })
            let words = NSCompoundPredicate(andPredicateWithSubpredicates: [inEitherLanguage, NSPredicate(format: "label CONTAINS %@", line)])
            let said = springboard.descendants(matching: .any).matching(words).firstMatch.waitForExistence(timeout: 20)
            attachScreenshot("phone-app-island-tiny-\(name)", app: springboard)
            if !said { print("UI_ISLAND_TREE " + springboard.debugDescription.replacingOccurrences(of: "\n", with: " | ")) }
            XCTAssertTrue(said, "the small island does not say \(starts[0]) with \(line)")
        }
    }

    func testSharingStaysOnUntilYouTurnItOff() throws {
        let app = DemoApp.launch("next-27-phone-app-sharing")
        let keeps = app.switches["phone-sharing.stays-on"]
        XCTAssertTrue(keeps.waitForExistence(timeout: 10), "there is no way to end sharing each time")
        XCTAssertEqual(keeps.value as? String, "1", "sharing does not stay on by itself")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "没在办事时 Himawari 不看")).firstMatch.exists)
        attachScreenshot("phone-app-sharing", app: app)
        keeps.switches.firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { keeps.value as? String == "0" }, "turning it off did nothing")
    }

    func testAFingerOnTheCoverIsFeltWhereItLandsAndReachesNothingBeneath() throws {
        let app = DemoApp.launch("next-27-phone-app-finger")
        let felt = app.staticTexts["finger.felt"]
        XCTAssertTrue(felt.waitForExistence(timeout: 10), "the page is not shown")
        XCTAssertEqual(felt.label, "waiting", "something was felt before any finger came down")
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { felt.label != "waiting" }, "the finger was not felt")
        let spot = felt.label.split(separator: " ").compactMap { Double($0) }
        XCTAssertEqual(spot.count, 2)
        XCTAssertEqual(spot.first ?? 0, 300, accuracy: 10)
        XCTAssertEqual(spot.last ?? 0, 600, accuracy: 10)
        XCTAssertEqual(app.staticTexts["finger.beneath"].label, "untouched", "the finger also pressed what lies beneath the cover")
        XCTAssertEqual(app.staticTexts["finger.left"].label, "stayed", "the app thinks it left the screen")
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { app.staticTexts["finger.beneath"].label == "pressed" }, "the cover is still there")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended, "the app did not leave the screen")
        app.activate()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { app.staticTexts["finger.left"].label == "left" }, "the app did not notice it left the screen")
    }
}
