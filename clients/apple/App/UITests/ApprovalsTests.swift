import XCTest

@MainActor
final class ApprovalsTests: XCTestCase {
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
        signIn.press(forDuration: Self.pressLongerThanTheFirstPicture)
        XCTAssertTrue(username.waitForExistence(timeout: 10), "the live picture changed under the finger and the press was lost")
        attachScreenshot("login form opened by a press during live pictures", app: app)
    }

    func testTryTapNothing() { tryTheLoginButton(during: "nothing", press: nil) }
    func testTryTapStall() { tryTheLoginButton(during: "stall", press: nil) }
    func testTryTapStallThenEverything() { tryTheLoginButton(during: "stallThenEverything", press: nil) }
    func testTryPressStepRewritten() { tryTheLoginButton(during: "stepRewritten", press: Self.pressLongerThanTheFirstPicture) }
    func testTryPressApprovalsReloaded() { tryTheLoginButton(during: "approvalsReloaded", press: Self.pressLongerThanTheFirstPicture) }
    func testTryPressStepLeavesWaiting() { tryTheLoginButton(during: "stepLeavesWaiting", press: Self.pressLongerThanTheFirstPicture) }

    private func tryTheLoginButton(during: String, press: TimeInterval?) {
        let app = DemoApp.launch("next-20-chat-hand-over-live", arguments: ["-HimawariDemoDuringPress", during])
        let signIn = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 10), "the chat shows no hand-over card offering to type the login")
        if let press { signIn.press(forDuration: press) } else { signIn.tap() }
        let opened = app.textFields["browserSignIn.username"].firstMatch.waitForExistence(timeout: 6)
        attachScreenshot("after pressing during \(during)", app: app)
        XCTAssertTrue(opened, "the press was lost during \(during)")
    }

    func testPressingTakeOverWhileTheLivePictureChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        openLiveBrowser(in: app, pressing: app.buttons["handOver.takeOver"].firstMatch)
    }

    func testPressingTheLivePictureWhileItChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        openLiveBrowser(in: app, pressing: app.buttons["browser.live.preview"].firstMatch)
    }

    func testPressingTheWorkingRowWhileItsLivePictureAppearsOpensThisRoundsSteps() {
        let app = DemoApp.launch("next-20-chat-browser-starts")
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the working row cannot be tapped")
        let picture = app.buttons["browser.live.preview"].firstMatch
        XCTAssertFalse(picture.exists, "the browser picture is there before the browser started")
        row.press(forDuration: Self.pressLongerThanTheFirstPicture)
        let steps = app.navigationBars[SourceText.zh("HimawariChat", "process.sheet.title")]
        XCTAssertTrue(steps.waitForExistence(timeout: 10), "the live picture appeared under the finger and the press was lost")
    }

    private static let pressLongerThanTheFirstPicture: TimeInterval = 0.6

    private func openLiveBrowser(in app: XCUIApplication, pressing target: XCUIElement) {
        XCTAssertTrue(target.waitForExistence(timeout: 10), "the chat does not show \(target)")
        let close = app.buttons["browser.live.close"].firstMatch
        XCTAssertFalse(close.exists, "the live browser is open before anyone pressed")
        target.press(forDuration: Self.pressLongerThanTheFirstPicture)
        XCTAssertTrue(close.waitForExistence(timeout: 10), "the live picture changed under the finger and the press was lost")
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
