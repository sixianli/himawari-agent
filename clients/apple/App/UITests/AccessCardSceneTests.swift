import XCTest

@MainActor
final class AccessCardSceneTests: XCTestCase {
    private let scene = "next-33-chat-access-cards"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func words(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    func testEachCardSaysWhatItIsForAndItsButtonSaysWhatHappensNext() {
        let app = DemoApp.launch(scene)
        XCTAssertTrue(words("在 我的 MacBook 上点一下", in: app).waitForExistence(timeout: 10), "what the Mac has to allow does not say where to tap")
        attachScreenshot("access cards, newest", app: app)
        for (button, use) in [("去设置打开", "用来：找附近的药店"), ("选文件夹", "用来：在你选的文件夹里找：租房合同"), ("继续", "用来：看明天上午的日程")] {
            let action = app.buttons[button].firstMatch
            for _ in 0..<6 where !action.isHittable { app.swipeDown() }
            XCTAssertTrue(action.isHittable, "no card offers \(button)")
            XCTAssertTrue(words(use, in: app).exists, "the card with \(button) does not say what it is for")
        }
        attachScreenshot("access cards, oldest", app: app)
        XCTAssertEqual(app.buttons.matching(identifier: "access.give").matching(NSPredicate(format: "label CONTAINS '允许' OR label CONTAINS '同意'")).count, 0, "a button claims to allow what only the system can")
        XCTAssertFalse(app.buttons["先不给"].exists, "the card asks for a second answer")
    }
}
