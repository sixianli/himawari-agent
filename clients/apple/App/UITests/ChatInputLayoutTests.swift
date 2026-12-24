import XCTest

@MainActor
final class ChatInputLayoutTests: XCTestCase {
    private let module = "HimawariChat"
    private let touch: CGFloat = 44
    private let slack: CGFloat = 0.5

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testAnEmptyInputIsOneLineTallAndEveryButtonCanBeTouched() {
        let app = DemoApp.launch("04-chat")
        let bar = element("chat.composer", in: app)
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "the chat has no input bar")
        attachScreenshot("composer-empty", app: app)
        XCTAssertLessThanOrEqual(bar.frame.height, touch + slack, "the empty input bar is \(bar.frame.height) points tall")
        checkTouchSizes(["chat.attach", "chat.microphone"], in: app)
        XCTAssertFalse(app.buttons["chat.send"].exists, "an empty input offers to send")
        XCTAssertFalse(app.buttons["chat.stop"].exists, "a chat that is not working offers to stop")
    }

    func testWritingSwapsTheMicrophoneForSendAndDeletingSwapsItBack() {
        let app = DemoApp.launch("04-chat")
        let field = element("chat.input", in: app)
        let microphone = app.buttons["chat.microphone"].firstMatch
        let send = app.buttons["chat.send"].firstMatch
        XCTAssertTrue(microphone.waitForExistence(timeout: 10), "an empty input has no microphone")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        attachScreenshot("composer-keyboard", app: app)
        field.typeText("hi")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "writing did not bring up send")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 3) { !microphone.exists }, "the microphone stayed beside send")
        checkTouchSizes(["chat.attach", "chat.send"], in: app)
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 2))
        XCTAssertTrue(microphone.waitForExistence(timeout: 5), "deleting everything did not bring the microphone back")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 3) { !send.exists }, "send stayed with nothing written")
    }

    func testTheInputGrowsWithItsLinesAndStopsAtSix() {
        let one = DemoApp.launch("next-21-composer-words")
        let oneBar = element("chat.composer", in: one)
        XCTAssertTrue(oneBar.waitForExistence(timeout: 10), "the chat has no input bar")
        let oneHeight = oneBar.frame.height
        attachScreenshot("composer-words", app: one)
        XCTAssertLessThanOrEqual(oneHeight, touch + slack, "one line of text makes the input bar \(oneHeight) points tall")
        one.terminate()
        let many = DemoApp.launch("next-21-composer-lines")
        let manyBar = element("chat.composer", in: many)
        XCTAssertTrue(manyBar.waitForExistence(timeout: 10), "the chat has no input bar")
        attachScreenshot("composer-lines", app: many)
        XCTAssertGreaterThan(manyBar.frame.height, oneHeight * 1.5, "a long message does not make the input bar taller")
        let field = element("chat.input", in: many)
        field.tap()
        field.typeText(String(repeating: "more and more words ", count: 14))
        attachScreenshot("composer-most-lines", app: many)
        XCTAssertLessThanOrEqual(manyBar.frame.height, touch + 5 * 24, "the input bar grew past six lines: \(manyBar.frame.height) points")
        XCTAssertTrue(many.buttons["chat.send"].firstMatch.isHittable, "a long message pushed send out of reach")
    }

    func testTheQuoteAndTheAttachmentsSitInsideTheInputBar() {
        let app = DemoApp.launch("next-21-composer-full")
        let bar = element("chat.composer", in: app)
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "the chat has no input bar")
        let quote = labelled(SourceText.zh(module, "chat.reply.toAgent"), in: app)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "the quote is not shown")
        attachScreenshot("composer-full", app: app)
        XCTAssertTrue(bar.frame.contains(quote.frame), "the quote at \(quote.frame) is outside the input bar at \(bar.frame)")
        let removes = ["IMG_4210.jpg", "东京都丰岛区", "大阪行程.txt"].map { app.buttons[SourceText.zh(module, "attach.remove").replacingOccurrences(of: "%@", with: $0)].firstMatch }
        for remove in removes {
            XCTAssertTrue(remove.waitForExistence(timeout: 5), "an attachment has no button to take it away")
            XCTAssertTrue(bar.frame.insetBy(dx: -slack, dy: -slack).contains(remove.frame), "an attachment at \(remove.frame) is outside the input bar at \(bar.frame)")
            XCTAssertGreaterThanOrEqual(min(remove.frame.width, remove.frame.height), touch - slack, "the button that takes an attachment away is \(remove.frame.size)")
        }
        for remove in removes { remove.tap() }
        app.buttons[SourceText.zh(module, "chat.reply.cancel")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { bar.frame.height <= self.touch + self.slack }, "the input bar did not go back to one line after taking everything away: \(bar.frame.height)")
        XCTAssertFalse(quote.exists, "the quote stayed after cancelling it")
    }

    func testStopStaysWhileItWorksWhetherOrNotSomethingIsWritten() {
        let app = DemoApp.launch("16-chat-states-8-writing-file")
        let stop = app.buttons["chat.stop"].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 10), "no stop button while it works")
        checkTouchSizes(["chat.attach", "chat.microphone", "chat.stop"], in: app)
        attachScreenshot("composer-working", app: app)
        app.terminate()
        let written = DemoApp.launch("next-21-composer-working")
        XCTAssertTrue(written.buttons["chat.stopBesideSend"].firstMatch.waitForExistence(timeout: 10), "writing while it works hid stop")
        checkTouchSizes(["chat.attach", "chat.stopBesideSend", "chat.send"], in: written)
        attachScreenshot("composer-working-words", app: written)
        XCTAssertLessThan(written.buttons["chat.stopBesideSend"].firstMatch.frame.midX, written.buttons["chat.send"].firstMatch.frame.midX, "send is not the rightmost button")
    }

    func testDictationCanBeDiscardedOrStoppedToEdit() {
        let app = DemoApp.launch("next-21-composer-dictating")
        let heard = element("chat.dictation", in: app)
        XCTAssertTrue(heard.waitForExistence(timeout: 10), "dictating shows no words")
        XCTAssertTrue(app.waitFor(10) { heard.label == "明天下午三点提醒我给田中打电话" }, "the spoken words are not shown: \(heard.label)")
        attachScreenshot("composer-dictating", app: app)
        checkTouchSizes(["chat.dictate.discard", "chat.dictate.finish", "chat.send"], in: app)
        XCTAssertFalse(app.buttons["chat.microphone"].exists, "the microphone shows while it is already listening")
        app.buttons["chat.dictate.discard"].firstMatch.tap()
        let microphone = app.buttons["chat.microphone"].firstMatch
        XCTAssertTrue(microphone.waitForExistence(timeout: 5), "discarding did not bring back the empty input")
        XCTAssertFalse(heard.exists, "discarding left the spoken words")
        XCTAssertFalse(app.buttons["chat.send"].exists, "discarding left something to send")
        microphone.tap()
        XCTAssertTrue(app.waitFor(10) { heard.exists && heard.label == "明天下午三点提醒我给田中打电话" }, "dictating again shows no words")
        app.buttons["chat.dictate.finish"].firstMatch.tap()
        let field = element("chat.input", in: app)
        XCTAssertTrue(app.waitFor(5) { (field.value as? String) == "明天下午三点提醒我给田中打电话" }, "stopping did not leave the words in the input: \((field.value as? String) ?? "nothing")")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "stopping did not bring up the keyboard to edit the words")
        attachScreenshot("composer-dictated", app: app)
    }

    func testAtTheLargestTextSizeTheWordsSitAboveTheButtons() {
        let app = DemoApp.launch("next-21-composer-working", textSize: DemoApp.largestText)
        let field = element("chat.input", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        attachScreenshot("composer-largest-text", app: app)
        let window = app.windows.firstMatch.frame
        for id in ["chat.attach", "chat.stopBesideSend", "chat.send"] {
            let button = app.buttons[id].firstMatch
            XCTAssertGreaterThanOrEqual(button.frame.minY, field.frame.maxY - 1, "\(id) sits beside the words and squeezes them")
            XCTAssertTrue(window.contains(button.frame), "\(id) is off the screen at \(button.frame)")
        }
        XCTAssertGreaterThan(field.frame.width, window.width * 0.7, "the words have only \(field.frame.width) points at the largest text size")
    }

    func testAtTheLargestTextSizeThePlaceAndTheFileInTheInputBarAreWideEnoughToRead() {
        let names = [SourceText.zh(module, "chat.attachment.photo"), SourceText.zh(module, "place.title"), "大阪行程.txt"]
        for largest in [false, true] {
            let app = largest ? DemoApp.launch("next-21-composer-full", textSize: DemoApp.largestText) : DemoApp.launch("next-21-composer-full")
            let bar = element("chat.composer", in: app)
            XCTAssertTrue(bar.waitForExistence(timeout: 10), "the chat has no input bar")
            if largest { attachScreenshot("composer-full-largest-text", app: app) }
            let shown = bar.descendants(matching: .any).matching(identifier: "chat.composer.attachment").allElementsBoundByIndex
            XCTAssertEqual(shown.count, names.count, "the input bar does not read out each attachment as one thing")
            for (attachment, name) in zip(shown, names) {
                let frame = attachment.frame
                XCTAssertTrue(attachment.label.hasPrefix(name) && attachment.label != name, "\(name) is read out as \(attachment.label)")
                XCTAssertTrue(frame.minY >= bar.frame.minY - slack && frame.maxY <= bar.frame.maxY + slack, "\(name) at \(frame) sticks out of the input bar at \(bar.frame)")
            }
            for (attachment, name) in zip(shown, names).dropFirst() {
                if largest {
                    XCTAssertGreaterThan(attachment.frame.width, 3 * touch, "\(name) is squeezed into \(attachment.frame.width) points at the largest text size")
                } else {
                    XCTAssertLessThan(attachment.frame.width, 2 * touch, "\(name) no longer sits in a small tile at the usual text size")
                }
            }
            app.terminate()
        }
    }

    func testWhatWasWrittenIsStillThereAfterTheAppIsKilledAndGoneOnceSent() {
        let words = "周五去大阪，先订"
        var app = DemoApp.launch("next-21-composer-kept")
        clearInput(in: app)
        element("chat.input", in: app).typeText(words)
        attachScreenshot("composer-before-kill", app: app)
        Thread.sleep(forTimeInterval: 1.5)
        app.terminate()

        app = DemoApp.launch("next-21-composer-kept")
        let field = element("chat.input", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        XCTAssertTrue(app.waitFor(5) { (field.value as? String) == words }, "what was written is gone after the app was killed: \((field.value as? String) ?? "nothing")")
        attachScreenshot("composer-after-kill", app: app)
        app.buttons["chat.send"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !app.buttons["chat.send"].exists }, "sending did not empty the input")
        Thread.sleep(forTimeInterval: 1.5)
        app.terminate()

        app = DemoApp.launch("next-21-composer-kept")
        XCTAssertTrue(app.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 10), "an empty input has no microphone")
        XCTAssertNotEqual(element("chat.input", in: app).value as? String, words, "what was already sent came back into the input")
        XCTAssertFalse(app.buttons["chat.send"].exists, "what was already sent came back into the input")
    }

    private func clearInput(in app: XCUIApplication) {
        let field = element("chat.input", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        field.tap()
        guard app.buttons["chat.send"].exists, let left = field.value as? String else { return }
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: left.count))
    }

    private func checkTouchSizes(_ ids: [String], in app: XCUIApplication) {
        for id in ids {
            let button = app.buttons[id].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5), "there is no \(id) button")
            XCTAssertTrue(button.isHittable, "\(id) cannot be touched")
            XCTAssertGreaterThanOrEqual(min(button.frame.width, button.frame.height), touch - slack, "\(id) can only be touched within \(button.frame.size)")
        }
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
