import UIKit
import XCTest

@MainActor
final class ChatMessageMenuTests: XCTestCase {
    private let module = "HimawariChat"
    private let fruitQuestion = "这周买哪些水果"
    private let fruitAnswer = "苹果、葡萄和橘子"
    private let otherRounds = ["8:50 出门", "明天不下雨"]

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
        let app = DemoApp.launch("04-chat")
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer cannot be touched")
        let whole = answer.label
        let item = app.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch
        let firstLine = answer.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 40, dy: 12))
        XCTAssertTrue(DemoApp.longPress(at: firstLine, for: 1.5, until: item), "long-pressing the answer did not offer select text")
        item.tap()
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "choosing select text did not make the answer selectable where it is")
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), "selecting text did not show the edit menu")
        copy.tap()
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !inPlace.exists }, "tapping elsewhere did not end selecting")
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5), "the chat has no input")
        let empty = (field.value as? String) ?? ""
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
        XCTAssertTrue(DemoApp.longPress(field, for: 1.2, until: paste), "after copying the selection, long-pressing the chat input did not offer Paste")
        paste.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { ((field.value as? String) ?? "") != empty }, "pasting after copying the selection put nothing into the chat input")
        let copied = (field.value as? String) ?? ""
        XCTAssertTrue(whole.contains(copied), "the selection \(copied) is not part of the answer")
        XCTAssertLessThan(copied.count, whole.count / 2, "select text still selects the whole answer instead of the word under the finger, it copied \(copied)")
    }

    func testLongPressingAWordAndChoosingSelectSelectsExactlyThatWord() {
        for word in ["菠萝", "桃子", "香蕉"] {
            let app = DemoApp.launch("next-17-chat-fruits")
            let line = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", word)).firstMatch
            XCTAssertTrue(line.waitForExistence(timeout: 10), "the line \(word) is not on screen")
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.isHittable }, "the line \(word) cannot be touched")
            let item = app.buttons[SourceText.zh(module, "chat.menu.select")].firstMatch
            let middle = line.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            XCTAssertTrue(DemoApp.longPress(at: middle, for: 1.5, until: item), "long-pressing \(word) did not offer select text")
            item.tap()
            let inPlace = app.textViews["chat.selectInPlace"].firstMatch
            XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "choosing select text did not make the answer selectable where it is")
            let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
            XCTAssertTrue(copy.waitForExistence(timeout: 5), "selecting text did not show the edit menu")
            attachScreenshot("selected-\(word)", app: app)
            copy.tap()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !inPlace.exists }, "tapping elsewhere did not end selecting")
            let field = app.descendants(matching: .any)["chat.input"].firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 5), "the chat has no input")
            let empty = (field.value as? String) ?? ""
            let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
            XCTAssertTrue(DemoApp.longPress(field, for: 1.2, until: paste), "after copying the selection, long-pressing the chat input did not offer Paste")
            paste.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { ((field.value as? String) ?? "") != empty }, "pasting after copying the selection put nothing into the chat input")
            XCTAssertEqual((field.value as? String) ?? "", word, "long-pressing \(word) and choosing select text selected something else")
            app.terminate()
        }
    }

    func testDoubleTappingAWordSelectsItAndAskingAboutItQuotesOnlyThatWord() {
        let app = DemoApp.launch("next-17-chat-fruits")
        let line = answerLine(endingWith: "菠萝", in: app)
        line.tap()
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertFalse(inPlace.waitForExistence(timeout: 1.5), "a single tap started selecting")
        let tapped = line.frame
        line.doubleTap()
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "double-tapping a word did not start selecting")
        let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), "double-tapping a word did not show the edit menu")
        XCTAssertFalse(copy.frame.intersects(tapped), "the edit menu covers the selected word: menu \(copy.frame), word \(tapped)")
        attachScreenshot("double-tapped-word", app: app)
        ask(in: app)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !inPlace.exists }, "asking about the words did not end selecting")
        let quote = replyBar(in: app)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "asking about the words did not show them above the input")
        attachScreenshot("quoted-word", app: app)
        XCTAssertTrue(quote.label.contains("菠萝"), "the quote above the input is not the word that was selected: \(quote.label)")
        XCTAssertFalse(quote.label.contains("苹果") || quote.label.contains("水果"), "the quote above the input holds more than the selected word: \(quote.label)")
        app.terminate()
    }

    func testTheWordsStayWhereTheyAreWhenSelectingStarts() throws {
        for (scene, tapped, watched, awayFromTheSelection) in [("next-17-chat-fruits", "这周的水果：", "桃子", false), ("04-chat", "帮我看下几点出门合适", "帮我看下几点出门合适", true)] {
            let app = DemoApp.launch(scene)
            let line = answerLine(endingWith: tapped, in: app)
            let whole = answerLine(endingWith: watched, in: app).frame
            let area = awayFromTheSelection ? CGRect(x: whole.midX, y: whole.minY, width: whole.width / 2, height: whole.height / 2) : whole
            let before = try inkRows(in: area, of: app)
            let spot = line.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.2))
            let pressed = spot.screenPoint
            spot.doubleTap()
            XCTAssertTrue(app.textViews["chat.selectInPlace"].firstMatch.waitForExistence(timeout: 5), "double-tapping \(tapped) did not start selecting")
            Thread.sleep(forTimeInterval: 0.6)
            let after = try inkRows(in: area, of: app)
            attachScreenshot("selecting-\(scene)", app: app)
            let copy = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["拷贝", "复制", "Copy"])).firstMatch
            XCTAssertTrue(copy.waitForExistence(timeout: 5), "selecting near the top of the chat did not show the edit menu")
            XCTAssertFalse(copy.frame.minY < pressed.y && pressed.y < copy.frame.maxY, "the edit menu covers the selected word in \(scene): menu \(copy.frame), word at \(pressed)")
            XCTAssertGreaterThan(before.count, 5, "no words were found where \(watched) is")
            XCTAssertEqual(Double(before.last ?? 0), Double(after.last ?? 0), accuracy: 1, "\(watched) moved up or down in \(scene) when selecting started: \(before) then \(after)")
            app.terminate()
        }
    }

    private func inkRows(in area: CGRect, of app: XCUIApplication) throws -> [Int] {
        let window = app.windows.firstMatch
        let image = try XCTUnwrap(window.screenshot().image.cgImage, "could not take a screenshot of the chat")
        let onePoint: CGFloat = 1
        return (0..<Int(area.height)).filter { row in
            PixelSample.count(in: CGRect(x: area.minX, y: area.minY + CGFloat(row), width: area.width, height: onePoint), of: image, in: window.frame) { $0.red < 90 && $0.green < 90 && $0.blue < 90 } > 0
        }
    }

    func testDoubleTappingYourOwnMessageSelectsAWordAndATripleTapSelectsTheParagraph() {
        let app = DemoApp.launch("04-chat")
        let own = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "帮我看下几点出门")).firstMatch
        XCTAssertTrue(own.waitForExistence(timeout: 10), "your own message is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { own.isHittable }, "your own message cannot be touched")
        let whole = own.label
        own.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25)).doubleTap()
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "double-tapping your own message did not start selecting")
        ask(in: app)
        let word = replyBar(in: app, to: "chat.reply.toOwner")
        XCTAssertTrue(word.waitForExistence(timeout: 5), "asking about a word of your own message did not show it above the input")
        XCTAssertFalse(word.label.contains(whole), "double-tapping your own message quoted all of it instead of a word: \(word.label)")
        app.terminate()

        let fruits = DemoApp.launch("next-17-chat-fruits")
        let title = answerLine(endingWith: "这周的水果：", in: fruits)
        title.tap(withNumberOfTaps: 3, numberOfTouches: 1)
        XCTAssertTrue(fruits.textViews["chat.selectInPlace"].firstMatch.waitForExistence(timeout: 5), "tapping three times did not start selecting")
        Thread.sleep(forTimeInterval: 0.6)
        attachScreenshot("triple-tapped-paragraph", app: fruits)
        ask(in: fruits)
        let paragraph = replyBar(in: fruits)
        XCTAssertTrue(paragraph.waitForExistence(timeout: 5), "asking about a paragraph did not show it above the input")
        XCTAssertTrue(paragraph.label.contains("这周的水果"), "tapping three times did not select the whole paragraph: \(paragraph.label)")
        XCTAssertFalse(paragraph.label.contains("苹果"), "tapping three times selected more than one paragraph: \(paragraph.label)")
        fruits.terminate()
    }

    func testPullingAMessageToTheRightRepliesToItOnlyOnceItIsPulledFarEnough() {
        let app = DemoApp.launch("04-chat")
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        let own = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "帮我看下几点出门")).firstMatch
        let quote = replyBar(in: app)
        pullRight(answer, "the answer", by: 40, in: app)
        XCTAssertFalse(quote.waitForExistence(timeout: 1.5), "pulling an answer 40 points already replied to it")
        pullRight(answer, "the answer", by: -140, in: app)
        XCTAssertFalse(quote.waitForExistence(timeout: 1.5), "pulling an answer to the left replied to it")
        let resting = answer.frame
        pullRight(answer, "the answer", by: 140, in: app)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "pulling an answer to the right did not reply to it")
        attachScreenshot("pulled-to-reply", app: app)
        XCTAssertTrue(quote.label.contains("会面定在"), "the reply is not to the answer that was pulled: \(quote.label)")
        app.buttons[SourceText.zh(module, "chat.reply.cancel")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !quote.exists }, "cancelling the reply did not take the quote away")
        XCTAssertEqual(answer.frame.minX, resting.minX, accuracy: 1, "the answer did not go back to its place after the pull")
        pullRight(own, "your own message", by: 90, in: app)
        XCTAssertTrue(replyBar(in: app, to: "chat.reply.toOwner").waitForExistence(timeout: 5), "pulling your own message to the right did not reply to it")
        app.terminate()

        let table = DemoApp.launch("next-2-chat-table")
        let code = table.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "lsof")).firstMatch
        pullRight(code, "the code block", by: 140, in: table)
        XCTAssertFalse(replyBar(in: table).waitForExistence(timeout: 1.5), "pulling a code block sideways replied to the message")
        table.terminate()
    }

    func testWordsSelectedWhileTheAnswerIsStillBeingWrittenStaySelectedUntilItIsDone() {
        let app = DemoApp.launch("next-17-chat-live-slow")
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        field.tap()
        field.typeText("帮我排一下")
        let send = app.buttons["chat.send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        send.tap()
        let below = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第6步")).firstMatch
        XCTAssertTrue(below.waitForExistence(timeout: 20), "the answer did not get to its sixth line")
        let middle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第4步")).firstMatch
        XCTAssertTrue(middle.isHittable, "the fourth line is not on screen: \(middle.frame)")
        let inPlace = app.textViews["chat.selectInPlace"].firstMatch
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the keyboard is already down, so this does not check a double tap with the keyboard up")
        middle.doubleTap()
        XCTAssertTrue(inPlace.waitForExistence(timeout: 5), "double-tapping an answer that is still being written did not start selecting")
        attachScreenshot("double-tapped-while-written", app: app)
        let begun = (inPlace.value as? String) ?? ""
        XCTAssertTrue(begun.contains("第1步"), "the double tap landed on another message: \(begun.suffix(40))")
        XCTAssertFalse(begun.contains("第24步"), "the answer was already finished when the words were selected, so this checks nothing: \(begun.suffix(40))")
        var last = begun
        var kept = true
        _ = DemoApp.waitUntil(timeout: 60) {
            kept = inPlace.exists
            if kept { last = (inPlace.value as? String) ?? last }
            return !kept || last.contains("第24步")
        }
        XCTAssertTrue(kept, "selecting ended while the answer was being written, after \(last.suffix(40))")
        XCTAssertTrue(last.contains("第24步"), "the selected answer stopped growing at \(last.suffix(40))")
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("selected-through-the-end", app: app)
        XCTAssertTrue(inPlace.exists, "the selection was lost when the answer was done")
        app.terminate()
    }

    func testTappingAQuoteOfAFewWordsGoesToThoseWordsInALongAnswer() {
        let app = DemoApp.launch("next-17-chat-quoted-words")
        let question = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "这一站有电梯吗")).firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 10), "the question about the words is not on screen")
        let line = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第6站")).matching(NSPredicate(format: "label CONTAINS %@", "先确认")).firstMatch
        XCTAssertFalse(line.exists && line.isHittable, "the quoted words are already on screen, so this checks nothing")
        let quote = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "第6站")).firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "the question does not show the words it is about")
        XCTAssertFalse(quote.label.contains("第7站"), "the question shows more than the quoted words: \(quote.label)")
        quote.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.exists && line.isHittable }, "tapping the quote did not bring the quoted words on screen")
        attachScreenshot("jumped-to-the-words", app: app)
        app.terminate()
    }

    func testTappingAMessageOnceStillPutsTheKeyboardAwayAndTappingThreeTimesWithItUpPicksTheParagraph() {
        let app = DemoApp.launch("next-17-chat-fruits")
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        field.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        let line = answerLine(endingWith: "菠萝", in: app)
        line.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !keyboard.exists }, "tapping a message once no longer puts the keyboard away")
        field.tap()
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5), "the keyboard did not come back")
        answerLine(endingWith: "菠萝", in: app).tap(withNumberOfTaps: 3, numberOfTouches: 1)
        XCTAssertTrue(app.textViews["chat.selectInPlace"].firstMatch.waitForExistence(timeout: 5), "tapping three times with the keyboard up did not start selecting")
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("triple-tapped-with-keyboard", app: app)
        ask(in: app)
        let quote = replyBar(in: app)
        XCTAssertTrue(quote.waitForExistence(timeout: 5), "asking about the paragraph did not show it above the input")
        XCTAssertTrue(quote.label.contains("菠萝"), "the taps landed on another line: \(quote.label)")
        XCTAssertFalse(quote.label.contains("芒果") || quote.label.contains("柠檬"), "tapping three times selected more than one line: \(quote.label)")
        app.terminate()
    }

    private func answerLine(endingWith words: String, in app: XCUIApplication) -> XCUIElement {
        let line = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH %@", words)).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the line \(words) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.isHittable }, "the line \(words) cannot be touched")
        return line
    }

    private func ask(in app: XCUIApplication) {
        let item = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", SourceText.zh(module, "chat.menu.quote"))).firstMatch
        XCTAssertTrue(item.waitForExistence(timeout: 5), "the edit menu does not offer to ask about the words")
        item.tap()
    }

    private func replyBar(in app: XCUIApplication, to key: String = "chat.reply.toAgent") -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, key))).firstMatch
    }

    private func pullRight(_ target: XCUIElement, _ name: String, by distance: CGFloat, in app: XCUIApplication) {
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(name) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(name) cannot be touched: \(target.frame) in \(app.frame)")
        let from = target.coordinate(withNormalizedOffset: CGVector(dx: distance < 0 ? 0.7 : 0.2, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: distance, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.1)
        Thread.sleep(forTimeInterval: 0.6)
    }

    func testOneOrdinaryLongPressOpensTheMenuOfALongAnswerAsReliablyAsOfAShortOne() {
        let long = singlePresses(scene: "next-17-chat-long-answer", text: "第20站")
        let short = singlePresses(scene: "04-chat", text: "8:50 出门")
        XCTAssertEqual(short.filter { $0 != nil }.count, short.count, "single 0.6 second presses on a short answer did not all open its menu: \(short)")
        XCTAssertEqual(long.filter { $0 != nil }.count, long.count, "single 0.6 second presses on a long answer opened its menu only \(long.filter { $0 != nil }.count) of \(long.count) times (seconds per press: \(long)); the short answer's: \(short)")
    }

    func testAPressWhoseFingerDriftsAFewPointsOpensTheMenuOfALongAnswerAsReliablyAsOfAShortOne() {
        let long = singlePresses(scene: "next-17-chat-long-answer", text: "第20站", drift: 4)
        let short = singlePresses(scene: "04-chat", text: "8:50 出门", drift: 4)
        XCTAssertEqual(short.filter { $0 != nil }.count, short.count, "presses drifting 4 points on a short answer did not all open its menu: \(short)")
        XCTAssertEqual(long.filter { $0 != nil }.count, long.count, "presses drifting 4 points on a long answer opened its menu only \(long.filter { $0 != nil }.count) of \(long.count) times (seconds per press: \(long)); the short answer's: \(short)")
    }

    private func singlePresses(scene: String, text: String, tries: Int = 5, drift: CGFloat? = nil) -> [TimeInterval?] {
        let app = DemoApp.launch(scene)
        let target = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(text) is not on screen in \(scene)")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(text) cannot be touched in \(scene)")
        let copy = app.buttons[SourceText.zh(module, "chat.menu.copy")].firstMatch
        var seconds: [TimeInterval?] = []
        for index in 0..<tries {
            if let drift {
                seconds.append(DemoApp.wobblyPressSeconds(target, drift: drift, hold: 0.6, until: copy, patience: 2))
            } else {
                seconds.append(DemoApp.singlePressSeconds(target, for: 0.6, until: copy, patience: 2))
            }
            attachScreenshot("\(scene)-press-\(index)", app: app)
            if copy.exists {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
                XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !copy.exists }, "the menu of \(text) did not close after tapping beside it")
            }
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(text) cannot be touched again in \(scene)")
        }
        app.terminate()
        return seconds
    }

    func testLongPressingAVeryLongAnswerLiftsItAtFullSizeAndItScrollsToTheEnd() {
        let app = DemoApp.launch("next-17-chat-long-answer")
        let line = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第20站")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "line 20 of the long answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.isHittable }, "line 20 of the long answer cannot be touched")
        let before = line.frame
        let copy = app.buttons[SourceText.zh(module, "chat.menu.copy")].firstMatch
        XCTAssertTrue(DemoApp.longPress(line, for: 1.5, until: copy), "long-pressing the long answer did not open its menu")
        let lift = app.descendants(matching: .any)["chat.lift.bubble"].firstMatch
        XCTAssertTrue(lift.waitForExistence(timeout: 5), "a long answer was not lifted into the scrollable layer")
        attachScreenshot("long-answer-lifted", app: app)
        let lifted = lift.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第20站")).firstMatch
        XCTAssertTrue(lifted.waitForExistence(timeout: 5), "the lifted answer does not show line 20")
        XCTAssertGreaterThanOrEqual(lifted.frame.height, before.height * 0.98, "the lifted answer was shrunk: line 20 went from \(before.height) to \(lifted.frame.height) points tall")
        let last = lift.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第40站")).firstMatch
        let scroll = app.descendants(matching: .any)["chat.lift.scroll"].firstMatch
        let reached = DemoApp.waitUntil(timeout: 1) { last.exists && last.frame.maxY <= copy.frame.minY && last.frame.minY >= 0 }
            || (0..<8).contains { _ in
                scroll.swipeUp()
                return DemoApp.waitUntil(timeout: 1) { last.exists && last.frame.maxY <= copy.frame.minY && last.frame.minY >= 0 }
            }
        attachScreenshot("long-answer-scrolled", app: app)
        XCTAssertTrue(reached, "scrolling the lifted answer never showed its last line above the menu")
        let beside = CGPoint(x: (app.frame.minX + lift.frame.minX) / 2, y: app.frame.midY)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: beside.x, dy: beside.y)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !lift.exists && !copy.exists }, "tapping beside the lifted answer at \(beside) did not put it down")
        app.terminate()
    }

    func testAShortAnswerYourOwnMessageAndACodeBlockAllLiftIntoTheSameLayerAndMenu() {
        let chat = DemoApp.launch("04-chat")
        liftsIntoTheSameLayer(chat, NSPredicate(format: "label CONTAINS %@", "8:50 出门"), name: "short-answer", stays: true)
        liftsIntoTheSameLayer(chat, NSPredicate(format: "label CONTAINS %@", "帮我看下几点出门"), name: "own-message", stays: true)
        chat.terminate()
        let rich = DemoApp.launch("next-5-chat-rich")
        liftsIntoTheSameLayer(rich, NSPredicate(format: "label CONTAINS %@", "func ride"), name: "code-block", stays: false)
        rich.terminate()
    }

    func testTheCopyButtonOnACodeBlockSaysItWasCopied() {
        let app = DemoApp.launch("next-5-chat-rich", arguments: ["-himawari.chat.copiedSeconds", "30"])
        let copy = app.buttons[SourceText.zh("HimawariChat", "chat.copyCode")].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 10), "the code block has no copy button")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(copy, in: app), "could not scroll to the copy button of the code block")
        let copied = app.staticTexts[SourceText.zh("HimawariChat", "chat.copied")].firstMatch
        XCTAssertFalse(copied.exists, "the chat says something was copied before the button was tapped")
        copy.tap()
        XCTAssertTrue(copied.waitForExistence(timeout: 10), "copying the code says nothing")
        copy.tap()
        XCTAssertFalse(DemoApp.waitUntil(timeout: 3) { !copied.exists }, "copying the code again put the notice away at once")
        app.terminate()
    }

    func testALiftedMessageKeepsTheChatFontAndSizeYouChose() {
        let usual = DemoApp.launch("04-chat")
        let usualAnswer = lift("8:50 出门", name: "answer-default", in: usual)
        let usualOwn = lift("帮我看下几点出门", name: "own-message-default", in: usual)
        usual.terminate()
        let app = DemoApp.launch("04-chat", arguments: ["-himawari.appearance.chatSizeStep", "2", "-himawari.appearance.chatFont", "serif"])
        let answer = lift("8:50 出门", name: "answer-chosen", in: app)
        let own = lift("帮我看下几点出门", name: "own-message-chosen", in: app)
        app.terminate()
        XCTAssertGreaterThan(answer.resting.height, usualAnswer.resting.height * 1.1, "the chosen text size did not reach the chat: \(usualAnswer.resting) by default, \(answer.resting) two steps larger")
        XCTAssertEqual(answer.lifted.height, answer.resting.height, accuracy: 1, "the answer changed size when lifted: \(answer)")
        XCTAssertEqual(answer.lifted.width, answer.resting.width, accuracy: 1, "the answer changed font when lifted: \(answer)")
        XCTAssertGreaterThan(own.lifted.height, usualOwn.lifted.height * 1.1, "your own message lifts at the default text size: \(usualOwn.lifted) by default, \(own.lifted) two steps larger")
        XCTAssertTrue(own.resting.insetBy(dx: -1, dy: -1).contains(own.lifted), "your own message does not fit its bubble when lifted: \(own)")
    }

    private func lift(_ text: String, name: String, in app: XCUIApplication) -> (resting: CGRect, lifted: CGRect) {
        let label = NSPredicate(format: "label CONTAINS %@", text)
        let message = app.staticTexts.matching(label).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 10), "\(name) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { message.isHittable }, "\(name) cannot be touched")
        let resting = message.frame
        let menu = app.descendants(matching: .any)["chat.lift.menu"].firstMatch
        XCTAssertTrue(DemoApp.longPress(message, for: 1.5, until: menu), "long-pressing \(name) did not open its menu")
        let words = app.descendants(matching: .any)["chat.lift.bubble"].firstMatch.staticTexts.matching(label).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "the lifted \(name) does not show its words")
        var lifted = words.frame
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) {
            let last = lifted
            lifted = words.frame
            return lifted == last
        }, "the lifted \(name) never came to rest")
        attachScreenshot("\(name)-lifted", app: app)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.minX + 6, dy: app.frame.minY + 120)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !menu.exists }, "tapping the edge of the screen did not put \(name) down")
        return (resting, lifted)
    }

    func testOpeningTheLongPressMenuNeverRebuildsTheChatBehindIt() {
        for (scene, text) in [("04-chat", "8:50 出门"), ("next-17-chat-long-answer", "第20站")] {
            let app = DemoApp.launch(scene, arguments: ["-himawari.lift.timing", "1"])
            let target = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
            XCTAssertTrue(target.waitForExistence(timeout: 10), "\(text) is not on screen in \(scene)")
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(text) cannot be touched in \(scene)")
            let menu = app.descendants(matching: .any)["chat.lift.menu"].firstMatch
            let probe = app.descendants(matching: .any)["chat.lift.timing"].firstMatch
            var openings: [String] = []
            for count in 1...3 {
                XCTAssertTrue(DemoApp.longPress(target, for: 1, until: menu), "press \(count) on \(text) in \(scene) did not open its menu")
                XCTAssertTrue(DemoApp.waitUntil(timeout: 5) {
                    openings = ((probe.value as? String) ?? "").split(separator: "\n").map(String.init)
                    return openings.count >= count
                }, "press \(count) in \(scene) was not timed: \(openings)")
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.5)).tap()
                XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !menu.exists }, "the menu in \(scene) did not close")
            }
            print("UI_LIFT_OPENING \(scene) \(openings.joined(separator: "; "))")
            XCTAssertTrue(openings.allSatisfy { $0.hasPrefix("rebuilds=0 ") }, "opening the long-press menu rebuilt the chat behind it in \(scene), which holds up the haptic and the first frame: \(openings)")
            app.terminate()
        }
    }

    func testAFingerThatMovesAwayLetsTheMessageGoWhileItIsStillDown() {
        let app = DemoApp.launch("04-chat", arguments: ["-himawari.lift.timing", "1"])
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the short answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the short answer cannot be touched")
        let moved = app.descendants(matching: .any)["chat.lift.moved"].firstMatch
        XCTAssertEqual(moved.value as? String, "0")
        let start = answer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 60)), withVelocity: .slow, thenHoldForDuration: 1)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { moved.value as? String == "1" }, "a finger that scrolled away kept the message pressed until it left the screen")
        XCTAssertFalse(app.descendants(matching: .any)["chat.lift.menu"].firstMatch.exists, "scrolling from a message opened its long-press menu")
        app.terminate()
    }

    func testATapOnAMessageDoesNotLiftIt() {
        let app = DemoApp.launch("04-chat")
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the short answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the short answer cannot be touched")
        answer.tap()
        let menu = app.descendants(matching: .any)["chat.lift.menu"].firstMatch
        XCTAssertFalse(menu.waitForExistence(timeout: 2), "a plain tap on an answer opened its long-press menu")
        app.terminate()
    }

    func testADragThatStartsAsLateAsALongPressScrollsFromTheBlankSideWithoutOpeningAMenu() {
        let app = DemoApp.launch("next-17-chat-long-answer")
        let line = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "第20站")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "line 20 of the long answer is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.isHittable }, "line 20 of the long answer cannot be touched")
        let before = line.frame.minY
        let start = DemoApp.blankSide(of: app.collectionViews["chat.transcript"].firstMatch, atHeight: 0.3)
        start.press(forDuration: 1.5, thenDragTo: start.withOffset(CGVector(dx: 0, dy: 200)), withVelocity: .slow, thenHoldForDuration: 0.6)
        let menu = app.descendants(matching: .any)["chat.lift.menu"].firstMatch
        XCTAssertFalse(menu.waitForExistence(timeout: 2), "I-121: a drag on the blank side of the chat that began 1.5 seconds late opened a message menu, so on a slow machine the accessibility audit would look at the menu instead of the chat")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { line.frame.minY - before > 100 }, "I-121: dragging the blank side of the chat down by 200 points moved line 20 from \(before) only to \(line.frame.minY)")
        app.terminate()
    }

    private func liftsIntoTheSameLayer(_ app: XCUIApplication, _ label: NSPredicate, name: String, stays: Bool) {
        let target = app.descendants(matching: .any).matching(label).firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(name) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(name) cannot be touched")
        let before = target.frame
        let menu = app.descendants(matching: .any)["chat.lift.menu"].firstMatch
        XCTAssertTrue(DemoApp.longPress(target, for: 1.5, until: menu), "long-pressing \(name) did not open the one long-press menu")
        attachScreenshot("\(name)-lifted", app: app)
        let lift = app.descendants(matching: .any)["chat.lift.bubble"].firstMatch
        XCTAssertTrue(lift.exists, "\(name) was not lifted into the long-press layer")
        XCTAssertTrue(menu.buttons[SourceText.zh(module, "chat.menu.copy")].exists, "the menu of \(name) has no copy row")
        XCTAssertGreaterThanOrEqual(menu.frame.minY, lift.frame.maxY - 1, "the menu of \(name) covers the lifted message: menu \(menu.frame), message \(lift.frame)")
        if stays {
            XCTAssertTrue(lift.frame.insetBy(dx: -24, dy: -24).contains(CGPoint(x: before.midX, y: lift.frame.midY)), "\(name) jumped sideways when lifted: was \(before), lifted \(lift.frame)")
        }
        let beside = CGPoint(x: app.frame.minX + 6, y: app.frame.minY + 120)
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: beside.x, dy: beside.y)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !menu.exists }, "tapping the edge of the screen did not put \(name) down")
    }

    func testALongAnswerIsOneBubbleWithNoSeamAndLongPressingItsTableOpensTheAnswersMenu() {
        let app = DemoApp.launch("next-2-chat-format")
        let list = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "太赶")).firstMatch
        let table = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "只剩靠过道")).firstMatch
        XCTAssertTrue(list.waitForExistence(timeout: 10), "the list in the answer is not on screen")
        XCTAssertTrue(table.waitForExistence(timeout: 10), "the table in the answer is not on screen")
        for _ in 0 ..< 6 where !(table.isHittable && list.isHittable) {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: table.frame.minY > app.frame.midY ? 0.7 : 0.4))
            from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: table.frame.minY > app.frame.midY ? 0.5 : 0.6)))
            Thread.sleep(forTimeInterval: 0.6)
        }
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { table.isHittable }, "the table cannot be touched: \(table.frame) in \(app.frame)")
        Thread.sleep(forTimeInterval: 1)
        let window = app.windows.firstMatch
        guard let image = window.screenshot().image.cgImage else { return XCTFail("could not take a screenshot of the chat") }
        let frame = window.frame
        let page = PixelSample.color(of: image, in: frame, at: CGPoint(x: frame.minX + 2, y: list.frame.maxY))
        let inside = list.frame.minX - 4
        let seam = stride(from: list.frame.maxY + 1, to: table.frame.minY - 1, by: 1).filter { y in
            PixelSample.color(of: image, in: frame, at: CGPoint(x: inside, y: y)).close(to: page)
        }
        attachScreenshot("long-answer-one-bubble", app: app)
        XCTAssertTrue(list.frame.maxY < table.frame.minY, "the list is not above the table: \(list.frame) \(table.frame)")
        XCTAssertFalse(PixelSample.color(of: image, in: frame, at: CGPoint(x: inside, y: list.frame.midY)).close(to: page), "the answer has no bubble behind it")
        XCTAssertTrue(seam.isEmpty, "the answer is split into separate bubbles: the page shows through between the list and the table at \(seam.count) rows")
        let copy = app.buttons[SourceText.zh(module, "chat.menu.copy")].firstMatch
        XCTAssertTrue(DemoApp.longPress(table, for: 1.5, until: copy), "long-pressing the table did not open the answer's menu")
        Thread.sleep(forTimeInterval: 0.8)
        attachScreenshot("long-answer-lifted-whole", app: app)
    }

    func testAskingToDeleteOpensTheSameSheetAndOnlyTheOwnersTapDeletes() {
        let app = DemoApp.launch("next-21-chat-delete-offered")
        let offer = app.buttons["看看会删掉什么"].firstMatch
        XCTAssertTrue(offer.waitForExistence(timeout: 10), "the answer has no button to the deletion sheet")
        let deleted = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "这周买哪些水果")).firstMatch
        XCTAssertTrue(deleted.exists, "the round was gone before the owner deleted it")
        attachScreenshot("chat-deletion-offered", app: app)
        offer.tap()
        let title = app.staticTexts["删除这一轮聊天"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the button does not open the deletion sheet")
        app.buttons["取消"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "cancelling leaves the sheet open")
        XCTAssertTrue(deleted.exists, "cancelling deleted the round")
        XCTAssertTrue(offer.isEnabled, "the button cannot be tapped again after cancelling")
        offer.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the button opens the sheet only once")
        app.buttons["chat.deletion.confirm"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !deleted.exists }, "the round is still shown after it was deleted")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !offer.exists }, "the button still offers what is already deleted")
        XCTAssertTrue(app.buttons["chat.deleted.putBack"].firstMatch.waitForExistence(timeout: 5), "the deleted round cannot be put back from the chat")
        attachScreenshot("chat-deletion-offered-deleted", app: app)
    }

    func testDeletingARoundTakesBothMessagesAwayAndPuttingItBackBringsThemBack() {
        let app = DemoApp.launch("next-21-chat-delete-rounds")
        openDeletionSheet(app)
        XCTAssertTrue(app.staticTexts["删除这一轮聊天"].firstMatch.waitForExistence(timeout: 5), "the sheet does not say how much is deleted")
        for choice in ["一起忘掉 2 条记忆", "一起删 1 个文件"] {
            let toggle = app.switches[choice].firstMatch
            XCTAssertTrue(toggle.waitForExistence(timeout: 5), "\(choice) is not offered")
            XCTAssertEqual(toggle.value as? String, "1", "\(choice) does not start on")
        }
        let footer = app.staticTexts["chat.deletion.footer"].firstMatch
        XCTAssertTrue(footer.label.contains("7 天内可以从回收站放回"), "the sheet does not say it can be put back, it reads \(footer.label)")
        XCTAssertTrue(footer.label.contains("提醒会留着"), "the sheet does not say the reminder stays, it reads \(footer.label)")
        let confirm = app.buttons["chat.deletion.confirm"].firstMatch
        XCTAssertLessThanOrEqual(footer.frame.maxY, confirm.frame.minY, "the buttons cover the line that says what stays, line \(footer.frame), button \(confirm.frame)")
        attachScreenshot("chat-deletion-sheet", app: app)
        let memory = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "不喜欢太早的新干线")).firstMatch
        XCTAssertFalse(memory.exists, "the memories are listed before anyone asked to see them")
        app.buttons.matching(identifier: "chat.deletion.lines").firstMatch.tap()
        XCTAssertTrue(memory.waitForExistence(timeout: 5), "tapping the line does not show which memories are forgotten")
        XCTAssertEqual(app.switches["一起忘掉 2 条记忆"].firstMatch.value as? String, "1", "looking at the memories turned the switch off")
        let mention = app.buttons["chat.deletion.mention"].firstMatch
        XCTAssertTrue(mention.waitForExistence(timeout: 5), "the later mention is not listed")
        XCTAssertTrue(mention.label.contains("后面还有 1 处说到同一件事") && mention.label.contains("大阪那趟改成周六去了"), "the later mention does not say what it is, it reads \(mention.label)")
        XCTAssertFalse(mention.isSelected, "the later mention is ticked before anyone chose it")
        mention.tap()
        XCTAssertTrue(app.staticTexts["删除这 2 轮聊天"].firstMatch.waitForExistence(timeout: 5), "ticking the later mention did not add its round")
        XCTAssertTrue(mention.isSelected, "the ticked mention does not read as ticked")
        XCTAssertLessThanOrEqual(footer.frame.maxY, confirm.frame.minY, "opening the memories pushes the line under the buttons, line \(footer.frame), button \(confirm.frame)")
        attachScreenshot("chat-deletion-mention-ticked", app: app)
        mention.tap()
        XCTAssertTrue(app.staticTexts["删除这一轮聊天"].firstMatch.waitForExistence(timeout: 5), "unticking the later mention still deletes its round")
        app.buttons["chat.deletion.confirm"].firstMatch.tap()
        let putBack = app.buttons["chat.deleted.putBack"].firstMatch
        XCTAssertTrue(putBack.waitForExistence(timeout: 5), "deleting left no way to put it back")
        XCTAssertTrue(text("删掉了 1 轮", in: app).exists, "the chat does not say what was deleted")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !self.text(self.fruitQuestion, in: app).exists && !self.text(self.fruitAnswer, in: app).exists }, "part of the deleted round is still on screen")
        for other in otherRounds { XCTAssertTrue(text(other, in: app).exists, "\(other) went away with a round it is not part of") }
        attachScreenshot("chat-deleted-line", app: app)
        putBack.tap()
        XCTAssertTrue(text(fruitQuestion, in: app).waitForExistence(timeout: 5), "putting back did not bring the question back")
        XCTAssertTrue(text(fruitAnswer, in: app).exists, "putting back did not bring the answer back")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !putBack.exists }, "the deleted line stayed after putting back")
    }

    func testPickingMoreRoundsCountsWholeRoundsAndCancellingDeletesNothing() {
        let app = DemoApp.launch("next-21-chat-pick-rounds")
        let count = app.staticTexts["chat.pick.count"].firstMatch
        XCTAssertTrue(count.waitForExistence(timeout: 10), "picking rounds has no count")
        XCTAssertEqual(count.label, picked(1))
        let rows = app.buttons.matching(identifier: "chat.round.pick")
        XCTAssertEqual(rows.count, 3, "each round should have exactly one circle")
        rows.element(boundBy: 2).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { count.label == self.picked(2) }, "tapping a question did not pick its round, it reads \(count.label)")
        attachScreenshot("chat-pick-rounds", app: app)
        app.buttons.matching(identifier: "chat.round.part").element(boundBy: 2).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { count.label == self.picked(1) }, "tapping the answer did not unpick the same round, it reads \(count.label)")
        rows.element(boundBy: 2).tap()
        let delete = app.buttons["chat.pick.delete"].firstMatch
        delete.tap()
        XCTAssertTrue(app.staticTexts["删除这 2 轮聊天"].firstMatch.waitForExistence(timeout: 5), "the sheet does not say two rounds")
        XCTAssertFalse(app.buttons["多选几轮"].exists, "the sheet offers to pick more while already picking")
        app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "取消", "chat.pick.cancel")).firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { delete.isHittable }, "cancelling the sheet did not go back to picking")
        rows.element(boundBy: 1).tap()
        rows.element(boundBy: 2).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !delete.isEnabled }, "nothing is picked but it can still be deleted")
        app.buttons["chat.pick.cancel"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !count.exists }, "cancelling did not end picking")
        for line in otherRounds + [fruitQuestion, fruitAnswer] { XCTAssertTrue(text(line, in: app).exists, "\(line) is gone although nothing was deleted") }
        XCTAssertFalse(app.buttons["chat.deleted.putBack"].exists, "the chat says something was deleted")
        openDeletionSheet(app)
        app.buttons["多选几轮"].firstMatch.tap()
        XCTAssertTrue(count.waitForExistence(timeout: 5), "choosing more from the sheet did not start picking")
        XCTAssertEqual(count.label, picked(1))
    }

    private func picked(_ count: Int) -> String {
        SourceText.zh(module, "chat.pick.count").replacingOccurrences(of: "%d", with: "\(count)")
    }

    private func text(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func openDeletionSheet(_ app: XCUIApplication) {
        choose("chat.menu.delete", fromTheMenuOf: fruitAnswer, in: app)
    }

    func testTheTimeOfAMessageStaysOffTheScreenUntilTheChatIsPulledAside() {
        let resting = DemoApp.launch("04-chat")
        XCTAssertEqual(markedPixels(besideTheMessagesOf: resting, from: 14, to: 0), 0, "part of a message's time shows at the edge of the screen before the chat is pulled aside")
        resting.terminate()
        let pulled = DemoApp.launch("next-5-chat-sent-times")
        XCTAssertGreaterThan(markedPixels(besideTheMessagesOf: pulled, from: 78, to: 16), 0, "pulling the chat aside does not show when the messages were sent")
        XCTAssertEqual(markedPixels(besideTheMessagesOf: pulled, from: 14, to: 0), 0, "the time of a message is cut off by the edge of the screen")
    }

    func testPullingATableOrACodeBlockSidewaysLeavesTheMessagesWhereTheyAre() {
        let app = DemoApp.launch("next-2-chat-table", arguments: ["-himawari.chat.pulled", "1"])
        let farthest = app.descendants(matching: .any)["chat.transcript.pulled"].firstMatch
        let table = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "身为日本人的我自己也")).firstMatch
        let code = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "lsof")).firstMatch
        let words = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "所以整句的主张是")).firstMatch
        XCTAssertTrue(farthest.waitForExistence(timeout: 15), "the chat does not report how far it was pulled aside")
        attachScreenshot("table", app: app)
        pull(table, "the table", in: app)
        XCTAssertEqual(farthest.value as? String, "0", "pulling the table sideways moved the messages")
        pull(code, "the code block", in: app)
        XCTAssertEqual(farthest.value as? String, "0", "pulling the code block sideways moved the messages")
        pull(words, "the words", in: app)
        XCTAssertGreaterThan(Int(farthest.value as? String ?? "") ?? 0, 20, "pulling the words sideways no longer shows when the messages were sent")
    }

    private func pull(_ target: XCUIElement, _ name: String, in app: XCUIApplication) {
        XCTAssertTrue(target.waitForExistence(timeout: 10), "\(name) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { target.isHittable }, "\(name) cannot be touched: \(target.frame) in \(app.frame)")
        let from = target.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.5))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: -160, dy: 0)))
        Thread.sleep(forTimeInterval: 0.6)
    }

    private func markedPixels(besideTheMessagesOf app: XCUIApplication, from far: CGFloat, to near: CGFloat) -> Int {
        let question = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "几点出门合适")).firstMatch
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(question.waitForExistence(timeout: 10), "the question is not on screen")
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer is not on screen")
        Thread.sleep(forTimeInterval: 1)
        let window = app.windows.firstMatch
        guard let image = window.screenshot().image.cgImage else { return -1 }
        attachScreenshot("beside-the-messages", app: app)
        let frame = window.frame
        let page = PixelSample.color(of: image, in: frame, at: CGPoint(x: frame.maxX - 2, y: answer.frame.maxY + 60))
        let strip = CGRect(x: frame.maxX - far, y: question.frame.minY, width: far - near, height: answer.frame.maxY - question.frame.minY)
        return PixelSample.count(in: strip, of: image, in: frame) { !$0.close(to: page) }
    }

    private func choose(_ key: String, fromTheMenuOf text: String, in app: XCUIApplication) {
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer \(text) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer \(text) cannot be touched")
        let item = app.buttons[SourceText.zh(module, key)].firstMatch
        XCTAssertTrue(DemoApp.longPress(answer, for: 1.5, until: item), "long-pressing the answer did not offer \(SourceText.zh(module, key))")
        item.tap()
    }

    private func text(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    func testJSONInAnAnswerIsLaidOutAndOpensInTheSameTwoLooks() throws {
        let app = DemoApp.launch("next-5-chat-json")
        let open = app.buttons.matching(identifier: "chat.openCode")
        XCTAssertTrue(open.firstMatch.waitForExistence(timeout: 10), "the JSON in the answer cannot be opened")
        XCTAssertEqual(open.count, 1, "a code block that is not JSON offers the JSON page")
        XCTAssertTrue(text("  \"city\": \"大阪\"", in: app).exists, "the JSON is still on one line")
        open.firstMatch.tap()
        XCTAssertTrue(app.buttons["看得懂的"].firstMatch.waitForExistence(timeout: 5), "the JSON page did not open")
        XCTAssertTrue(app.buttons["原始数据"].firstMatch.exists, "the JSON page has no raw data")
    }
}

enum PixelSample {
    struct RGB {
        let red: Int
        let green: Int
        let blue: Int

        func close(to other: RGB) -> Bool {
            abs(red - other.red) <= 2 && abs(green - other.green) <= 2 && abs(blue - other.blue) <= 2
        }
    }

    static func color(of image: CGImage, in frame: CGRect, at point: CGPoint) -> RGB {
        let scale = CGFloat(image.width) / frame.width
        let x = min(max(0, Int(((point.x - frame.minX) * scale).rounded())), image.width - 1)
        let y = min(max(0, Int(((point.y - frame.minY) * scale).rounded())), image.height - 1)
        let onePixel = 1
        var pixel = [UInt8](repeating: 0, count: 4)
        let drawn = pixel.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: onePixel,
                height: onePixel,
                bitsPerComponent: 8,
                bytesPerRow: 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: -x, y: -(image.height - 1 - y), width: image.width, height: image.height))
            return true
        }
        guard drawn else { return RGB(red: -100, green: -100, blue: -100) }
        return RGB(red: Int(pixel[0]), green: Int(pixel[1]), blue: Int(pixel[2]))
    }

    static func count(in area: CGRect, of image: CGImage, in frame: CGRect, where matches: (RGB) -> Bool) -> Int {
        let scale = CGFloat(image.width) / frame.width
        let pixelArea = CGRect(x: (area.minX - frame.minX) * scale, y: (area.minY - frame.minY) * scale, width: area.width * scale, height: area.height * scale)
        guard let cut = image.cropping(to: pixelArea.integral) else { return -1 }
        var pixels = [UInt8](repeating: 0, count: cut.width * cut.height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: cut.width,
                height: cut.height,
                bitsPerComponent: 8,
                bytesPerRow: cut.width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(cut, in: CGRect(x: 0, y: 0, width: cut.width, height: cut.height))
            return true
        }
        guard drawn else { return -1 }
        return stride(from: 0, to: pixels.count, by: 4).filter { index in
            matches(RGB(red: Int(pixels[index]), green: Int(pixels[index + 1]), blue: Int(pixels[index + 2])))
        }.count
    }
}
