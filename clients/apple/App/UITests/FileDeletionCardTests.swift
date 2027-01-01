import XCTest

@MainActor
final class FileDeletionCardTests: XCTestCase {
    private let recoverable = "删了也能找回：在“做过的事”里点撤回。"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func card(_ scene: String) -> (app: XCUIApplication, delete: XCUIElement, picks: XCUIElementQuery) {
        let app = DemoApp.launch(scene)
        let picks = app.buttons.matching(identifier: "approval.deletion.pick")
        XCTAssertTrue(picks.element(boundBy: 1).waitForExistence(timeout: 10), "the card does not list both files")
        return (app, app.buttons["approval.deletion.delete"].firstMatch, picks)
    }

    func testOneCardListsEveryFileAndOneOfThemCanBeKept() {
        let (app, delete, picks) = card("next-32-chat-delete-files")
        XCTAssertEqual(app.buttons.matching(identifier: "approval.deletion.delete").count, 1, "the same matter asks more than once")
        XCTAssertTrue(app.staticTexts["要删掉这 2 个文件吗？"].exists, "the card does not ask about both files")
        XCTAssertTrue(app.staticTexts[recoverable].exists, "the card does not say the files can be brought back, in full")
        XCTAssertEqual(delete.label, "删掉 2 个")
        XCTAssertEqual(picks.count, 2)
        XCTAssertFalse(app.buttons["approval.heldFile.changes"].exists, "a deletion offers to view changes")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.always")].exists, "deleting your files offers to be allowed from now on")
        attachScreenshot("deletion card, both going", app: app)

        picks.element(boundBy: 0).tap()
        picks.element(boundBy: 1).tap()
        XCTAssertTrue(app.waitFor(5) { delete.label == "没选" }, "keeping both still offers to delete: \(delete.label)")
        XCTAssertFalse(delete.isEnabled, "nothing is picked and the delete button still works")
        attachScreenshot("deletion card, both kept", app: app)

        picks.element(boundBy: 0).tap()
        XCTAssertTrue(app.waitFor(5) { delete.label == "删掉 1 个" }, "the button does not count what is picked: \(delete.label)")
        XCTAssertEqual(picks.element(boundBy: 1).value as? String, "留下")
        attachScreenshot("deletion card, one kept", app: app)
        delete.tap()
        XCTAssertTrue(app.waitFor(5) { !delete.exists }, "the answer was not taken with the kept file named")
    }

    func testTappingAPictureShowsThatFile() {
        let (app, delete, _) = card("next-32-chat-delete-files")
        let second = app.buttons.matching(identifier: "approval.deletion.view").element(boundBy: 1)
        XCTAssertEqual(second.label, "看 cover-2.png")
        second.tap()
        XCTAssertTrue(app.waitFor(10) { app.navigationBars.staticTexts["cover-2.png"].exists || app.staticTexts["cover-2.png"].isHittable && !delete.isHittable }, "the file did not open")
        attachScreenshot("file opened from the deletion card", app: app)
    }

    func testAFileWithNoCopyIsNamedAsGoneForGoodUntilItIsKept() {
        let (app, _, picks) = card("next-32-chat-delete-files-for-good")
        let recovery = app.staticTexts["approval.deletion.recovery"].firstMatch
        XCTAssertTrue(recovery.exists)
        XCTAssertTrue(recovery.label.hasPrefix("没有存副本，删了找不回：cover-2.png。"), "the file that cannot come back is not named: \(recovery.label)")
        attachScreenshot("deletion card, one cannot come back", app: app)
        picks.element(boundBy: 1).tap()
        XCTAssertTrue(app.waitFor(5) { recovery.label == self.recoverable }, "the warning stays after that file is kept: \(recovery.label)")
    }
}
