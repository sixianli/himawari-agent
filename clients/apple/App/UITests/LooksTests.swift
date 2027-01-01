import XCTest

@MainActor
final class LooksTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testThePencilOpensTheLooksAndOneTapChangesIt() {
        let app = DemoApp.launch("looks-1-her")
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 10), "the portrait cannot be tapped to change the look")
        XCTAssertEqual(portrait.label, AppStrings.manage("changeLook"))
        portrait.tap()
        let cat = app.buttons["look.cat"].firstMatch
        let robot = app.buttons["look.robot"].firstMatch
        XCTAssertTrue(robot.waitForExistence(timeout: 10), "the sheet does not show the looks")
        XCTAssertTrue(cat.isSelected)
        XCTAssertFalse(robot.isSelected)
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the looks to choose from", app: app)
        for unfinished in ["拍一样东西", "说一句，换个新的"] {
            XCTAssertFalse(app.buttons[unfinished].exists, "\(unfinished) is shown before it works")
        }
        robot.tap()
        XCTAssertTrue(app.waitFor(5) { robot.isSelected && !cat.isSelected }, "one tap did not change the look")
        attachScreenshot("the looks after choosing the robot", app: app)
    }

    func testAServerWithoutLooksShowsNoPencil() {
        let app = DemoApp.launch("next-3-her")
        XCTAssertTrue(app.descendants(matching: .any)["her.portrait.working"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["her.look"].exists, "the pencil shows although there is nothing to choose from")
    }

    func testTheFirstLookPageStartsWithTheSunflowerAndOneTapOpensTheChat() {
        let app = DemoApp.launch("looks-2-first")
        let done = app.buttons["look.first.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "someone new is not asked what Himawari looks like")
        XCTAssertTrue(app.buttons["look.sunflower"].firstMatch.isSelected)
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("the first look page", app: app)
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "one tap did not leave the first look page")
        XCTAssertTrue(app.composer.waitForExistence(timeout: 10), "the chat is not behind the first look page")
    }

    func testTheFirstLookPageFitsAtTheLargestTextSize() {
        let app = DemoApp.launch("looks-2-first", textSize: DemoApp.largestText)
        let done = app.buttons["look.first.done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        XCTAssertTrue(done.isHittable, "the button is out of reach at the largest text size")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.buttons["look.sunflower"].firstMatch, in: app), "the looks are out of reach at the largest text size")
        attachScreenshot("the first look page at the largest text size", app: app)
    }
}
