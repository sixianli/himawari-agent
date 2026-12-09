import XCTest

@MainActor
final class ChatOptionsTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testPickingAnOptionFoldsAllTheOptionsAway() {
        let app = DemoApp.launch("next-2-chat-options")
        let labels = ["查哪家最便宜", "发售前一天提醒我", "不用了"]
        let options = labels.map { app.buttons[$0].firstMatch }
        for (label, option) in zip(labels, options) {
            XCTAssertTrue(option.waitForExistence(timeout: 10), "the answer has no option \(label)")
            XCTAssertTrue(option.isEnabled, "the option \(label) cannot be picked before anything was picked")
        }
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(options[1], in: app), "could not scroll to the option \(labels[1])")
        options[1].tap()
        for (label, option) in zip(labels, options) {
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !option.exists }, "the option \(label) is still shown after \(labels[1]) was picked")
        }
    }

    func testAnAnsweredChoiceShowsWhatWasPickedAndNoLongerShowsTheOptions() {
        let app = DemoApp.launch("next-2-chat-options-chosen")
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "chat.option.chosen")].firstMatch.waitForExistence(timeout: 10), "the chat does not say which option was picked")
        XCTAssertFalse(app.buttons["先记进日历"].firstMatch.exists, "the options of an answered choice are still shown")
    }

    func testAReplyThatChangedMemoriesSaysSoInOneLineAndAnOrdinaryReplyDoesNot() {
        let app = DemoApp.launch("next-13-chat-memory-notice")
        XCTAssertTrue(app.buttons["顺带改了 2 条记忆，1 条拿不准"].firstMatch.waitForExistence(timeout: 10), "the reply does not say the cascade changed memories")
        XCTAssertTrue(app.buttons["整理时作废了 1 条记忆"].firstMatch.exists, "the reply does not say the tidy-up removed a memory")
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertEqual(plain.buttons.matching(NSPredicate(format: "label CONTAINS %@", "条记忆")).count, 0, "an answer that changed no memory shows a memory line")
    }
}
