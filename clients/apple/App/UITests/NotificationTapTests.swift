import XCTest

@MainActor
final class NotificationTapTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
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
