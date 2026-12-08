import UIKit
import XCTest

@MainActor
final class ChatMessageMenuTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testReplyingQuotesTheAnswerAboveTheInputAndCancelTakesItAway() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.reply", fromTheMenuOf: "8:50 出门", in: app)
        let quote = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, "chat.reply.toAgent"))).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "choosing reply did not show who you are replying to above the input")
        let cancel = app.buttons[SourceText.zh(module, "chat.reply.cancel")].firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 5), "the reply has no button to cancel it")
        cancel.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !quote.exists }, "cancelling the reply did not take the quote away")
    }

    func testCopyingAnAnswerPutsItWhereYouCanPasteIt() {
        UIPasteboard.general.string = ""
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.copy", fromTheMenuOf: "8:50 出门", in: app)
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the chat has no input")
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
        XCTAssertTrue(DemoApp.longPress(field, for: 1.2, until: paste), "after copying, long-pressing the chat input did not offer Paste")
        paste.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { ((field.value as? String) ?? "").contains("8:50 出门") }, "pasting after copying did not put the answer into the chat input, it reads \((field.value as? String) ?? "nothing")")
    }

    func testSelectingTextSelectsItRightInTheBubbleAndTappingElsewhereEndsIt() {
        let app = DemoApp.launch("04-chat")
        choose("chat.menu.select", fromTheMenuOf: "8:50 出门", in: app)
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "choosing select text did not make the answer selectable where it is")
        XCTAssertTrue(((inPlace.value as? String) ?? "").contains("8:50 出门"), "the selectable text is not the answer, it reads \((inPlace.value as? String) ?? "nothing")")
        XCTAssertFalse(app.navigationBars.firstMatch.buttons.matching(NSPredicate(format: "label IN %@", ["完成", "Done"])).firstMatch.exists, "select text still opens a separate page")
        let input = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5), "the chat has no input")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !inPlace.exists }, "tapping elsewhere did not end selecting")
    }

    func testSelectingTextStartsFromTheWordUnderTheFingerNotTheWholeAnswer() {
        UIPasteboard.general.string = ""
        let app = DemoApp.launch("04-chat")
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer cannot be touched")
        let whole = answer.label
        let item = app.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch
        let firstLine = answer.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 40, dy: 12))
        for _ in 0..<3 where !item.exists {
            firstLine.press(forDuration: 1.5)
            _ = item.waitForExistence(timeout: 3)
        }
        XCTAssertTrue(item.exists, "long-pressing the answer did not offer select text")
        item.tap()
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "choosing select text did not make the answer selectable where it is")
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), "selecting text did not show the edit menu")
        copy.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !(UIPasteboard.general.string ?? "").isEmpty }, "copying the selection put nothing on the pasteboard")
        let copied = UIPasteboard.general.string ?? ""
        XCTAssertTrue(whole.contains(copied), "the selection \(copied) is not part of the answer")
        XCTAssertLessThan(copied.count, whole.count / 2, "select text still selects the whole answer instead of the word under the finger, it copied \(copied)")
    }

    private func choose(_ key: String, fromTheMenuOf text: String, in app: XCUIApplication) {
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer \(text) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer \(text) cannot be touched")
        let item = app.buttons[SourceText.zh(module, key)].firstMatch
        XCTAssertTrue(DemoApp.longPress(answer, for: 1.5, until: item), "long-pressing the answer did not offer \(SourceText.zh(module, key))")
        item.tap()
    }
}
