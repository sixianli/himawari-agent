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

    private func canBeRefused(in app: XCUIApplication) -> Bool {
        app.buttons.matching(identifier: "access.decline").allElementsBoundByIndex.contains { $0.isHittable && $0.label == "先不给" }
    }

    func testEachCardSaysWhatItIsForAndItsButtonSaysWhatHappensNext() {
        let app = DemoApp.launch(scene)
        let connect = app.buttons["连接 Notion"].firstMatch
        XCTAssertTrue(connect.waitForExistence(timeout: 10), "an app that is not connected brings up no card")
        XCTAssertTrue(connect.isHittable, "the newest card's button is not in reach")
        XCTAssertTrue(words("登录在 Notion 自己的页面上做", in: app).exists, "the card does not say where the sign-in happens")
        XCTAssertTrue(canBeRefused(in: app), "the card for an app that is not connected cannot be refused")
        attachScreenshot("access cards, newest", app: app)
        let onMac = words("在 我的 MacBook 上点一下", in: app)
        for _ in 0..<6 where !onMac.isHittable { app.swipeDown() }
        XCTAssertTrue(onMac.isHittable, "what the Mac has to allow does not say where to tap")
        XCTAssertTrue(canBeRefused(in: app), "what the Mac has to allow cannot be refused from here")
        for (button, use) in [("去设置打开", "用来：找附近的药店"), ("选文件夹", "用来：在你选的文件夹里找：租房合同"), ("继续", "用来：看明天上午的日程")] {
            let action = app.buttons[button].firstMatch
            for _ in 0..<6 where !action.isHittable { app.swipeDown() }
            XCTAssertTrue(action.isHittable, "no card offers \(button)")
            XCTAssertTrue(words(use, in: app).exists, "the card with \(button) does not say what it is for")
            XCTAssertTrue(canBeRefused(in: app), "the card with \(button) cannot be refused")
        }
        attachScreenshot("access cards, oldest", app: app)
        XCTAssertEqual(app.buttons.matching(identifier: "access.give").matching(NSPredicate(format: "label CONTAINS '允许' OR label CONTAINS '同意'")).count, 0, "a button claims to allow what only the system can")
    }
}
