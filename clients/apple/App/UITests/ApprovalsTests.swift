import XCTest

@MainActor
final class ApprovalsTests: XCTestCase {
    private static let readableContrast = 4.5
    private let module = "HimawariManage"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheListSwitchesBetweenWaitingAndHandled() {
        let app = DemoApp.launch("17-today-more-1-approvals")
        let card = firstCard(in: app)
        app.buttons[SourceText.zh(module, "approval.segment.handled")].firstMatch.tap()
        let approved = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, "approval.status.approved"))).firstMatch
        XCTAssertTrue(approved.waitForExistence(timeout: 5), "switching to handled did not list what was already decided")
        XCTAssertFalse(card.exists, "switching to handled still lists what is waiting")
        waitingSegment(in: app).tap()
        XCTAssertTrue(card.waitForExistence(timeout: 5), "switching back did not list what is waiting again")
    }

    func testOpeningARequestShowsWhyHimawariIsAsking() {
        let app = DemoApp.launch("next-3-her-approvals")
        firstCard(in: app).tap()
        let why = app.staticTexts[SourceText.zh(module, "approval.why")].firstMatch
        XCTAssertTrue(why.waitForExistence(timeout: 5), "opening the request did not show why Himawari is asking")
        let back = app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(back.waitForExistence(timeout: 5), "the request page has no back button")
        back.tap()
        XCTAssertTrue(waitingSegment(in: app).waitForExistence(timeout: 5), "going back from the request did not return to the waiting list")
        XCTAssertTrue(firstCard(in: app).exists, "the alarm request is gone from the waiting list after going back")
    }

    func testPressingTheLoginButtonWhileTheLivePictureChangesOpensTheLoginForm() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        let signIn = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 10), "the chat shows no hand-over card offering to type the login")
        let username = app.textFields["browserSignIn.username"].firstMatch
        XCTAssertFalse(username.exists, "the login form is open before anyone pressed the button")
        attachScreenshot("hand-over card before pressing", app: app)
        XCTAssertTrue(onePress(on: signIn, opens: username), "the live picture changed under the finger and the press was lost")
        attachScreenshot("login form opened by a press during live pictures", app: app)
    }

    func testPressingTheLoginButtonWhileTheStepLeavesWaitingOpensTheLoginForm() {
        let app = DemoApp.launch("next-20-chat-hand-over-step-moves")
        let signIn = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 10), "the chat shows no hand-over card offering to type the login")
        XCTAssertTrue(onePress(on: signIn, opens: app.textFields["browserSignIn.username"].firstMatch), "the step left waiting under the finger and the press was lost")
    }

    func testTheMainButtonStaysReadableWhileTheLoginFormIsStillEmpty() {
        for appearance in ["light", "dark"] {
            let app = DemoApp.launch("next-20-chat-hand-over-live", appearance: appearance)
            let fill = app.buttons["browserSignIn.fill"].firstMatch
            XCTAssertTrue(DemoApp.tap(app.buttons["handOver.signIn"].firstMatch, until: fill), "\(appearance): the login form did not open")
            XCTAssertFalse(fill.isEnabled, "\(appearance): the login form can be sent before anything was typed")
            XCTAssertTrue(waitUntilStill(fill), "\(appearance): the login form kept moving")
            attachScreenshot("login form with its main button off, \(appearance)", app: app)
            let window = app.windows.firstMatch
            let label = fill.frame.insetBy(dx: fill.frame.height / 2, dy: fill.frame.height / 6)
            XCTAssertTrue(window.frame.contains(label), "\(appearance): the main button is off the screen: \(fill.frame)")
            let pixels = window.screenshot().image.cgImage.flatMap { ScreenPixels($0, pointWidth: window.frame.width) }
            let contrast = pixels?.weakestMark(in: label, ignoringEdges: true) ?? 1
            print("UI_TEST_DETAIL main button off \(appearance) contrast=\(contrast)")
            XCTAssertGreaterThanOrEqual(contrast, Self.readableContrast, "\(appearance): the words on the main button cannot be read while it is off")
            app.terminate()
        }
    }

    private func waitUntilStill(_ element: XCUIElement) -> Bool {
        var last = element.frame
        return DemoApp.waitUntil(timeout: 5) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
            defer { last = element.frame }
            return element.frame == last
        }
    }

    func testTheAnswerButtonsStandOnTopOfEachOtherWhenTheTextIsLargestAndSideBySideOtherwise() {
        for (size, stacked) in [(DemoApp.largestText, true), (nil, false)] {
            let app = DemoApp.launch("next-20-chat-hand-over-live", textSize: size)
            let confirm = app.buttons["handOver.takeOver"].firstMatch
            let decline = app.buttons["handOver.decline"].firstMatch
            XCTAssertTrue(confirm.waitForExistence(timeout: 10) && decline.exists, "the hand-over card has no buttons")
            attachScreenshot("the hand-over card, text size \(size ?? "standard")", app: app)
            for button in [confirm, decline] {
                XCTAssertGreaterThan(button.frame.width, button.frame.height, "“\(button.label)” is squeezed until each character has its own line")
            }
            if stacked {
                XCTAssertLessThanOrEqual(confirm.frame.maxY, decline.frame.minY, "the buttons still share one line at the largest text")
            } else {
                XCTAssertEqual(confirm.frame.midY, decline.frame.midY, accuracy: 1, "the buttons are not on one line at the standard text size")
            }
            app.terminate()
        }
    }

    func testPressingTakeOverWhileTheLivePictureChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        openLiveBrowser(in: app, pressing: app.buttons["handOver.takeOver"].firstMatch)
    }

    func testPressingTheLivePictureWhileItChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        openLiveBrowser(in: app, pressing: app.buttons["browser.live.preview"].firstMatch)
        XCTAssertTrue(app.buttons["chat.stop"].firstMatch.isHittable, "the page offers no stop while Himawari waits for the owner")
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.watching"].firstMatch.label.contains(SourceText.zh("HimawariChat", "browser.live.waiting")), "the page does not say Himawari is waiting for the owner")
        attachScreenshot("the page above the card Himawari waits on", app: app)
        let cards = app.buttons.matching(identifier: "handOver.takeOver")
        XCTAssertTrue(cards.allElementsBoundByIndex.contains { $0.isHittable }, "the card Himawari is waiting on is not under the page")
        XCTAssertTrue(app.buttons.matching(identifier: "handOver.signIn").allElementsBoundByIndex.contains { $0.isHittable }, "the page took away typing the login")
        let input = app.descendants(matching: .any)["chat.input"].firstMatch
        input.tap()
        input.typeText("13:00")
        XCTAssertTrue(app.buttons["chat.stopBesideSend"].firstMatch.isHittable, "typing to Himawari took the stop away")
        XCTAssertTrue((input.value as? String)?.contains("13:00") == true, "the owner cannot type while watching the browser")
        attachScreenshot("the page above the words the owner types", app: app)
        let page = app.descendants(matching: .any)["browser.live.page"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 5), "the page the owner watches is not there to touch")
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.driving"].firstMatch.waitForExistence(timeout: 5), "a finger on the page in the chat did not reach it")
        app.buttons["browser.live.close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["browser.live.close"].firstMatch.waitForNonExistence(timeout: 5), "putting the page away left it open")
        XCTAssertTrue((input.value as? String)?.contains("13:00") == true, "putting the page away lost what the owner typed")
    }

    func testPressingTheWorkingRowWhileItsLivePictureAppearsOpensThisRoundsSteps() {
        let app = DemoApp.launch("next-20-chat-browser-starts")
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the working row cannot be tapped")
        let picture = app.buttons["browser.live.preview"].firstMatch
        XCTAssertFalse(picture.exists, "the browser picture is there before the browser started")
        let steps = app.navigationBars[SourceText.zh("HimawariChat", "process.sheet.title")]
        XCTAssertTrue(onePress(on: row, opens: steps), "the live picture appeared under the finger and the press was lost")
    }

    private func onePress(on target: XCUIElement, opens page: XCUIElement) -> Bool {
        let longerThanTheFirstPicture: TimeInterval = 0.6
        return DemoApp.singlePressSeconds(target, for: longerThanTheFirstPicture, until: page, patience: 10) != nil
    }

    private func openLiveBrowser(in app: XCUIApplication, pressing target: XCUIElement) {
        XCTAssertTrue(target.waitForExistence(timeout: 10), "the chat does not show \(target)")
        let close = app.buttons["browser.live.close"].firstMatch
        XCTAssertFalse(close.exists, "the live browser is open before anyone pressed")
        XCTAssertTrue(onePress(on: target, opens: close), "the live picture changed under the finger and the press was lost")
    }

    private func firstCard(in app: XCUIApplication) -> XCUIElement {
        let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "用 Himawari 的闹钟")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the waiting list does not show the alarm request")
        return card
    }

    private func waitingSegment(in app: XCUIApplication) -> XCUIElement {
        let prefix = SourceText.zh(module, "approval.segment.pending").components(separatedBy: "%d")[0]
        return app.buttons.matching(NSPredicate(format: "label MATCHES %@", NSRegularExpression.escapedPattern(for: prefix) + "[0-9]+")).firstMatch
    }

    func testTappingANotificationBannerKeepsTheAppRunning() {
        addUIInterruptionMonitor(withDescription: "notification permission") { alert in
            for label in ["允许", "Allow"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["HIMAWARI_E2E_LOCAL_NOTIFICATION"] = "1"
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "the app did not reach the foreground")
        app.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let predicate = NSPredicate(format: "label CONTAINS %@ OR identifier CONTAINS %@", "e2e-notification-tap", "e2e-notification-tap")
        let banner = springboard.descendants(matching: .any).matching(predicate).firstMatch
        let deadline = Date().addingTimeInterval(30)
        while !banner.exists && Date() < deadline {
            for label in ["允许", "Allow"] where springboard.alerts.buttons[label].exists {
                springboard.alerts.buttons[label].tap()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        if !banner.exists { print("UI_NOTIFICATION_TREE " + springboard.debugDescription.replacingOccurrences(of: "\n", with: " | ")) }
        XCTAssertTrue(banner.exists, "the notification banner never appeared")
        banner.tap()

        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the app is not running in the foreground after the notification was tapped")
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertEqual(app.state, .runningForeground, "the app quit after the notification was tapped")
        XCTAssertTrue(app.windows.firstMatch.exists, "the app shows no window after the notification was tapped")
    }
}
