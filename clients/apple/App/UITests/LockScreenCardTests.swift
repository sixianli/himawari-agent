import XCTest

@MainActor
final class LockScreenCardTests: XCTestCase {
    private static let tallestTheSystemShows: CGFloat = 160
    private static let scenes = ["23-listen-3", "23-listen-7-standby", "next-23-phone-lock-screen", "next-27-phone-app-lock-screen", "voice-7-lock-screen"]

    func testAtTheLargestTextNoCardOnTheLockScreenIsTallerThanTheSystemShows() throws {
        continueAfterFailure = true
        for scene in Self.scenes {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            let cards = app.descendants(matching: .any).matching(identifier: "lockScreen.card")
            XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 10), "\(scene): there is no card on the lock screen")
            attachScreenshot("lock-screen-cards-\(scene)", app: app)
            let heights = cards.allElementsBoundByIndex.map(\.frame.height)
            print("UI_TEST_DETAIL lock screen cards \(scene) heights=\(heights)")
            XCTAssertLessThanOrEqual(heights.max() ?? .infinity, Self.tallestTheSystemShows, "\(scene): the system cuts off what is below 160 points")
            app.terminate()
        }
    }
}
