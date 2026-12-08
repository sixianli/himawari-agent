import XCTest

@MainActor
final class AttachSheetTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheAttachSheetOffersEachWayAndClosesAndOpensAgain() {
        let app = DemoApp.launch("next-2-chat-attach")
        let title = app.navigationBars[SourceText.zh(module, "attach.title")]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the attach sheet did not open")
        for key in ["attach.files", "attach.location"] {
            XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, key))).firstMatch.exists, "the attach sheet does not offer \(SourceText.zh(module, key))")
        }
        XCTAssertTrue(app.buttons["attach.library"].exists, "the attach sheet does not offer the whole photo library as a row")
        title.buttons[SourceText.zh(module, "common.close")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the close button did not close the attach sheet")
        let add = app.buttons[SourceText.zh(module, "attach.add")].firstMatch
        XCTAssertTrue(add.waitForExistence(timeout: 5), "the chat has no \(SourceText.zh(module, "attach.add")) button")
        add.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5), "tapping \(SourceText.zh(module, "attach.add")) did not open the attach sheet again")
    }

    func testWhatIsChosenIsCountedOnTheAddButtonAndWaitsAboveTheInputBar() {
        let app = DemoApp.launch("next-2-chat-attach")
        let title = app.navigationBars[SourceText.zh(module, "attach.title")]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the attach sheet did not open")
        let done = app.buttons["attach.done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5), "the attach sheet has no add button after two things were chosen")
        XCTAssertEqual(done.label, SourceText.zh(module, "attach.done").replacingOccurrences(of: "%d", with: "2"), "the add button does not say how many things will be added")
        done.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the add button did not close the attach sheet")
        let names = ["大阪行程.txt", "酒店确认.txt"]
        for name in names {
            XCTAssertTrue(app.staticTexts[name].waitForExistence(timeout: 5), "\(name) is not waiting above the input bar after adding")
        }
        for name in names {
            app.buttons[SourceText.zh(module, "attach.remove").replacingOccurrences(of: "%@", with: name)].firstMatch.tap()
        }
        app.buttons[SourceText.zh(module, "attach.add")].firstMatch.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the attach sheet did not open again")
        XCTAssertFalse(app.buttons["attach.done"].exists, "the attach sheet offers to add things when nothing is chosen")
    }
}
