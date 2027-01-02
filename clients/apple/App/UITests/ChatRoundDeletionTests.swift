import XCTest

@MainActor
final class ChatRoundDeletionTests: XCTestCase {
    private let module = "HimawariChat"
    private let fruitQuestion = "这周买哪些水果"
    private let fruitAnswer = "苹果、葡萄和橘子"
    private let otherRounds = ["8:50 出门", "明天不下雨"]

    override func setUp() async throws {
        continueAfterFailure = false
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

    func testARealLengthSheetListsEverythingThatGoesAndKeepsItsButtonsInReach() {
        let app = DemoApp.launch("next-21-chat-delete-real-length")
        let confirm = app.buttons["chat.deletion.confirm"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 10), "the sheet has no delete button")
        attachScreenshot("chat-deletion-real-length", app: app)
        app.buttons.matching(identifier: "chat.deletion.lines").firstMatch.tap()
        XCTAssertTrue(text("爸爸膝盖不好", in: app).waitForExistence(timeout: 5), "the memories that go are not listed")
        XCTAssertTrue(confirm.isHittable, "the delete button is out of reach once the memories are listed")
        attachScreenshot("chat-deletion-real-length-memories", app: app)
        app.swipeUp()
        attachScreenshot("chat-deletion-real-length-mentions", app: app)
        XCTAssertTrue(confirm.isHittable, "the delete button scrolled away")
    }

    func testAtTheLargestTextTheSheetSaysEverythingAndItsChoicesCanBeReached() throws {
        let app = DemoApp.launch("next-21-chat-delete-real-length", textSize: DemoApp.largestText)
        let confirm = app.buttons["chat.deletion.confirm"].firstMatch
        let footer = app.staticTexts["chat.deletion.footer"].firstMatch
        XCTAssertTrue(footer.waitForExistence(timeout: 10), "the sheet does not say what stays")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { footer.frame.maxY <= confirm.frame.minY }, "the buttons cover the line that says what stays, line \(footer.frame), button \(confirm.frame)")
        attachScreenshot("chat-deletion-largest-text", app: app)
        let window = app.windows.firstMatch
        let pixels = try XCTUnwrap(window.screenshot().image.cgImage.flatMap { ScreenPixels($0, pointWidth: window.frame.width) })
        let drawn = try XCTUnwrap(pixels.words(in: footer.frame), "nothing is drawn where the line should be")
        XCTAssertEqual(drawn.ellipses, 0, "the line that says what stays is cut short")
        let memories = app.switches.firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(memories, in: app), "the choice to forget memories too is out of reach")
        XCTAssertLessThanOrEqual(memories.frame.maxY, confirm.frame.minY, "the buttons cover the choice to forget memories too")
        XCTAssertTrue(confirm.isHittable, "the delete button is out of reach")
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

    private func choose(_ key: String, fromTheMenuOf text: String, in app: XCUIApplication) {
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer \(text) is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer \(text) cannot be touched")
        let item = app.buttons[SourceText.zh(module, key)].firstMatch
        XCTAssertTrue(DemoApp.longPress(answer, for: 1.5, until: item), "long-pressing the answer did not offer \(SourceText.zh(module, key))")
        item.tap()
    }
}
