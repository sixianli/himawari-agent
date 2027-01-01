import XCTest

@MainActor
final class ChatOptionsTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testPickingAnOptionFoldsAllTheOptionsAway() {
        let app = DemoApp.launch("next-2-chat-options")
        let labels = ["查哪家最便宜", "发售前一天提醒我", "看二手"]
        let options = labels.map { app.buttons[$0].firstMatch }
        for (label, option) in zip(labels, options) {
            XCTAssertTrue(option.waitForExistence(timeout: 10), "the answer has no option \(label)")
            XCTAssertTrue(option.isEnabled, "the option \(label) cannot be picked before anything was picked")
        }
        XCTAssertEqual(Set(options.map { $0.frame.minY.rounded() }).count, 1, "three short options do not fit in one row")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(options[1], in: app), "could not scroll to the option \(labels[1])")
        options[1].tap()
        for (label, option) in zip(labels, options) {
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !option.exists }, "the option \(label) is still shown after \(labels[1]) was picked")
        }
        XCTAssertEqual(app.alerts.count, 0, "a pick that worked shows an alert")
    }

    func testOptionsSitSideBySideUnderTheAnswerOnOneScreenAndEachIsAFingerHigh() {
        let labels = ["采用《先问为什么》", "采用《复利不只在钱上》", "两条都要"]
        for textSize in [nil, DemoApp.largestText] {
            let app = DemoApp.launch("next-23-chat-options-two-candidates", textSize: textSize)
            let options = labels.map { app.buttons[$0].firstMatch }
            XCTAssertTrue(options[0].waitForExistence(timeout: 10), "the answer has no options")
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { options.allSatisfy(\.exists) }, "not every option is shown")
            let frames = options.map(\.frame)
            let screen = app.windows.firstMatch.frame
            for (index, frame) in frames.enumerated() {
                XCTAssertTrue(DemoApp.isFingerSized(frame.height), "the option \(labels[index]) is only \(frame.height) points high")
                XCTAssertTrue(frame.minX >= screen.minX && frame.maxX <= screen.maxX, "the option \(labels[index]) runs off the side: \(frame)")
                XCTAssertFalse(frames.dropFirst(index + 1).contains { $0.intersects(frame) }, "the option \(labels[index]) covers another")
            }
            guard textSize == nil else { continue }
            XCTAssertTrue(options.allSatisfy(\.isHittable), "not every option is on screen at once")
            XCTAssertLessThan(frames[0].height, 50, "an option with one line is \(frames[0].height) points high")
            XCTAssertLessThan(Set(frames.map { $0.minY.rounded() }).count, labels.count, "every option takes a row of its own")
            let answer = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "三次返工")).firstMatch
            XCTAssertTrue(answer.exists, "the answer is not shown with its options")
            XCTAssertLessThanOrEqual(answer.frame.maxY, frames[0].minY + 1, "the options cover the end of the answer")
        }
    }

    func testAnAnswerAsLongAsARealOneKeepsItsTwoRemindersApartAndTheLineAboutTheFileReadable() {
        let app = DemoApp.launch("next-27-chat-real-length")
        let labels = ["周三 20:00 提醒我定旅馆", "周六 10:00 提醒我给豆腐料理排号"]
        let options = labels.map { app.buttons[$0].firstMatch }
        XCTAssertTrue(options[0].waitForExistence(timeout: 10), "the long answer has no options")
        let screen = app.windows.firstMatch.frame
        for (label, option) in zip(labels, options) {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(option, in: app), "could not scroll to the option \(label)")
            XCTAssertTrue(option.frame.minX >= screen.minX && option.frame.maxX <= screen.maxX, "the option \(label) runs off the side: \(option.frame)")
        }
        XCTAssertFalse(options[0].frame.intersects(options[1].frame), "the two reminders cover each other")
        let note = app.descendants(matching: .any)["chat.fileNote.m3"].firstMatch
        XCTAssertTrue(note.exists, "the line about the changed file is missing")
        XCTAssertGreaterThanOrEqual(note.frame.minY, options.map(\.frame.maxY).max() ?? 0, "the line about the file covers the options")
        XCTAssertTrue(note.frame.maxX <= screen.maxX, "the long file name runs off the side: \(note.frame)")
        attachScreenshot("an answer as long as a real one", app: app)
    }

    func testAPickThatCouldNotBeSentSaysWhyAndTheOptionsComeBack() {
        let app = DemoApp.launch("next-2-chat-options-unreachable")
        let option = app.buttons["发售前一天提醒我"].firstMatch
        XCTAssertTrue(option.waitForExistence(timeout: 10), "the answer has no options")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(option, in: app), "could not scroll to the option")
        option.tap()
        let alert = app.alerts[SourceText.zh(module, "chat.option.unreachable")]
        XCTAssertTrue(alert.waitForExistence(timeout: 10), "nothing says why the pick was not sent")
        alert.buttons.firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !alert.exists }, "the alert does not close")
        XCTAssertTrue(option.waitForExistence(timeout: 5), "the options did not come back after the pick failed")
        XCTAssertTrue(option.isEnabled, "the option cannot be tapped again after it failed")
    }

    func testAnAnsweredChoiceShowsWhatWasPickedAndNoLongerShowsTheOptions() {
        let app = DemoApp.launch("next-2-chat-options-chosen")
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "chat.option.chosen")].firstMatch.waitForExistence(timeout: 10), "the chat does not say which option was picked")
        XCTAssertFalse(app.buttons["先记进日历"].firstMatch.exists, "the options of an answered choice are still shown")
    }

    func testAProjectHasOneCardUnderItsLatestAnswerThatSaysHowFarItReallyIs() throws {
        let done = DemoApp.launch("next-19-chat-project-done")
        let title = done.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "家庭账本做好了"))
        XCTAssertTrue(title.firstMatch.waitForExistence(timeout: 10), "a finished project has no card in the chat")
        XCTAssertEqual(done.buttons.matching(NSPredicate(format: "label == %@", "看项目")).count, 1, "one project has more than one card")
        XCTAssertTrue(done.buttons["打开"].exists, "a finished web project's card has no Open button")
        done.terminate()
        let lacking = DemoApp.launch("next-19-chat-project-lacking")
        XCTAssertTrue(lacking.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "照片整理工具还差 1 条")).firstMatch.waitForExistence(timeout: 10), "an unfinished project's card does not say how many are missing")
        XCTAssertFalse(lacking.buttons["打开"].exists, "an unfinished project with nothing to open offers Open")
        lacking.terminate()
        let led = DemoApp.launch("next-19-chat-project-led")
        let small = led.buttons["project.card"].firstMatch
        XCTAssertTrue(small.waitForExistence(timeout: 10), "a led project has no card in the chat")
        XCTAssertTrue(small.label.contains("团队任务板") && small.label.contains("1 件等你"), "the small card says \(small.label)")
        XCTAssertFalse(led.buttons["看项目"].exists, "the small card still has the buttons of the large one")
        led.terminate()
        let working = DemoApp.launch("next-19-chat-project-working")
        XCTAssertTrue(working.buttons["看做到哪了"].waitForExistence(timeout: 10), "a project in progress has no card")
        XCTAssertFalse(working.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "做好了")).allElementsBoundByIndex.contains { $0.label.contains("旅行地图") }, "a project in progress says it is done")
    }

    func testAReplyThatChangedMemoriesSaysSoInOneLineAndAnOrdinaryReplyDoesNot() {
        let app = DemoApp.launch("next-13-chat-memory-notice")
        XCTAssertTrue(app.buttons["顺带改了 2 条记忆，1 条可能要改"].firstMatch.waitForExistence(timeout: 10), "the reply does not say the cascade changed memories")
        XCTAssertTrue(app.buttons["整理时作废了 1 条记忆"].firstMatch.exists, "the reply does not say the tidy-up removed a memory")
        XCTAssertTrue(app.buttons["存了 86 条记忆"].firstMatch.exists, "the reply does not say how many memories the file stored")
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertEqual(plain.buttons.matching(NSPredicate(format: "label CONTAINS %@", "条记忆")).count, 0, "an answer that changed no memory shows a memory line")
    }

    func testAnAnswerToAForwardedLetterOpensThatLetterAndAnOrdinaryAnswerOffersNone() {
        let app = DemoApp.launch("next-20-chat-letter")
        let line = app.buttons["chat.letters"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the answer does not lead to the letter it was written from")
        XCTAssertEqual(line.label, "你转来的信")
        line.tap()
        XCTAssertTrue(app.staticTexts["转发：山田的报价"].firstMatch.waitForExistence(timeout: 10), "the letter did not open")
        app.buttons["关闭"].firstMatch.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 10), "closing the letter did not lead back to the chat")
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertFalse(plain.buttons["chat.letters"].exists, "an answer written without a letter offers one")
    }

    func testAReplyThatSavedASkillSaysWhichOneAndAnOrdinaryReplyDoesNot() {
        let app = DemoApp.launch("next-20-chat-skill-saved")
        XCTAssertTrue(app.buttons["存成了技能“做报销表”"].firstMatch.waitForExistence(timeout: 10), "the reply does not say which skill it saved")
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertEqual(plain.buttons.matching(NSPredicate(format: "label CONTAINS %@", "技能")).count, 0, "an answer that saved no skill shows a skill line")
    }

    func testAReplyThatChangedTheSoulCanBeTakenBackAndAnOlderOneCannot() {
        let app = DemoApp.launch("next-26-chat-soul-changed")
        let undo = app.buttons["chat.soul.undo"].firstMatch
        XCTAssertTrue(undo.waitForExistence(timeout: 10), "a reply that changed the Soul cannot be taken back")
        XCTAssertTrue(app.buttons["chat.soul.open"].firstMatch.exists, "the reply does not lead to the Soul page")
        undo.tap()
        XCTAssertTrue(app.staticTexts["换回来了，和改之前一样"].firstMatch.waitForExistence(timeout: 5), "taking it back says nothing")
        XCTAssertFalse(undo.exists, "it can be taken back twice")
        app.terminate()

        let older = DemoApp.launch("next-26-chat-soul-older")
        XCTAssertTrue(older.buttons["chat.soul.open"].firstMatch.waitForExistence(timeout: 10), "an older change does not lead to the Soul page")
        XCTAssertFalse(older.buttons["chat.soul.undo"].exists, "a change that is no longer in use can still be taken back")
        older.terminate()

        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertFalse(plain.buttons["chat.soul.open"].exists, "an ordinary answer shows a Soul change")
    }

    func testMessagesFromLineSaySoAndTheCardSaysWhereItWasAskedAndAnOrdinaryChatDoesNot() {
        let app = DemoApp.launch("next-20-chat-from-line")
        XCTAssertTrue(app.staticTexts["来自 LINE"].firstMatch.waitForExistence(timeout: 10), "a message from LINE does not say where it came from")
        XCTAssertEqual(app.staticTexts.matching(identifier: "来自 LINE").count, 2, "not every message from LINE says so")
        XCTAssertTrue(app.staticTexts["发回了 LINE"].firstMatch.exists, "the answer sent to LINE does not say so")
        let asked = NSPredicate(format: "label CONTAINS %@", "你在 LINE 里要的")
        XCTAssertTrue(app.descendants(matching: .any).matching(asked).firstMatch.waitForExistence(timeout: 5), "the approval card does not say it was asked in LINE")
        app.terminate()
        let plain = DemoApp.launch("next-19-chat-held-file")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertEqual(plain.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "LINE")).count, 0, "a chat that never used LINE names it")
    }

    func testASlashOffersTheSkillsAndPickingOnePutsItInTheComposer() {
        let app = DemoApp.launch("next-21-chat-skill-offers")
        let offered = app.buttons["chat.skill.expense-report"].firstMatch
        XCTAssertTrue(offered.waitForExistence(timeout: 10), "a slash in the composer offers no skills")
        XCTAssertTrue(app.buttons["chat.skill.documents"].firstMatch.exists, "a built-in skill is not offered")
        XCTAssertTrue(DemoApp.isFingerSized(offered.frame.height), "a skill row is shorter than a 44-point finger target")
        offered.tap()
        let tag = app.buttons["chat.skillTag"].firstMatch
        XCTAssertTrue(tag.waitForExistence(timeout: 5), "the picked skill does not show in the composer")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !offered.exists }, "the skills are still offered after one was picked")
        XCTAssertTrue(app.buttons["chat.send"].firstMatch.exists, "a named skill cannot be sent")
        tag.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !tag.exists }, "tapping the skill in the composer does not take it out")
        app.descendants(matching: .any)["chat.input"].firstMatch.tap()
        app.typeText("/usr/bin")
        XCTAssertFalse(offered.exists, "a path is taken for a skill")
    }

    func testAMessageThatNamedASkillShowsItAndNeverTheTag() {
        let app = DemoApp.launch("next-21-chat-skill-sent")
        XCTAssertTrue(app.staticTexts["用了技能 做报销表"].firstMatch.waitForExistence(timeout: 10), "the message does not say which skill it named")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "<skill")).count, 0, "the message shows the raw tag")
    }

    func testAReplyThatOwesSomethingSaysWhatIsMissingAndAnOrdinaryReplyDoesNot() {
        let app = DemoApp.launch("next-21-chat-owed")
        let line = app.buttons["chat-owed-notice"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the reply does not say it owes something")
        XCTAssertEqual(line.label, "欠着了，差：打电话")
        XCTAssertTrue(DemoApp.isFingerSized(line.frame.height), "the owed line is shorter than a 44-point finger target")
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertFalse(plain.buttons["chat-owed-notice"].exists, "an answer that recorded nothing shows an owed line")
    }

    func testAReplyThatWaitsForAToolSaysWhichAndAnOrdinaryReplyDoesNot() {
        let app = DemoApp.launch("next-30-chat-waiting")
        let line = app.buttons["chat-wait-notice"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the reply does not say what it waits for")
        XCTAssertEqual(line.label, "在等：联网搜索恢复")
        XCTAssertTrue(DemoApp.isFingerSized(line.frame.height), "the waiting line is shorter than a 44-point finger target")
        attachScreenshot("a reply that waits for a tool", app: app)
        app.terminate()
        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertFalse(plain.buttons["chat-wait-notice"].exists, "an answer that waits for nothing shows a waiting line")
    }

    func testWaitingMailsShowACountdownAboveTheComposerAndCanBeTakenBackInPartOrOneTap() {
        let app = DemoApp.launch("next-16-chat-held")
        let bar = app.staticTexts["held-bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "three waiting mails show no countdown above the composer")
        XCTAssertTrue(bar.label.hasSuffix("秒后：给田中发邀请信，等 3 件"), "the countdown does not say which mail goes out first and how many there are: \(bar.label)")
        let takeBack = app.buttons["held-withdraw"].frame
        XCTAssertTrue(DemoApp.isFingerSized(min(takeBack.width, takeBack.height)), "the take-back button is only \(takeBack.size) points, smaller than a 44-point finger target")
        app.buttons["held-withdraw"].tap()
        XCTAssertTrue(app.buttons["held-pick-held-1"].waitForExistence(timeout: 5), "taking back three mails does not let the owner pick which")
        XCTAssertTrue(app.buttons["held-withdraw-picked"].label == "全部撤回，一件都不做", "all three are not picked at first")
        XCTAssertTrue(DemoApp.isFingerSized(app.buttons["held-withdraw-picked"].frame.height), "the take-back-picked button is shorter than a 44-point finger target")
        app.buttons["held-pick-held-0"].tap()
        app.buttons["held-pick-held-1"].tap()
        XCTAssertEqual(app.buttons["held-withdraw-picked"].label, "撤回 1 件，其余照做")
        app.buttons["held-withdraw-picked"].tap()
        let fewer = NSPredicate(format: "label ENDSWITH %@", "秒后：给田中发邀请信，等 2 件")
        expectation(for: fewer, evaluatedWith: app.staticTexts["held-bar"])
        waitForExpectations(timeout: 5)
        app.buttons["held-withdraw"].tap()
        XCTAssertTrue(app.buttons["held-pick-held-0"].waitForExistence(timeout: 5), "taking back two mails does not let the owner pick which")
        app.buttons["held-pick-held-0"].tap()
        app.buttons["held-withdraw-picked"].tap()
        let onlyOne = NSPredicate(format: "label ENDSWITH %@", "秒后：给田中发邀请信")
        expectation(for: onlyOne, evaluatedWith: app.staticTexts["held-bar"])
        waitForExpectations(timeout: 5)
        attachScreenshot("one waiting mail named in the countdown", app: app)
        app.terminate()

        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.firstMatch.waitForExistence(timeout: 10), "the ordinary chat did not show")
        XCTAssertFalse(plain.staticTexts["held-bar"].exists, "a chat with nothing waiting shows a countdown")
    }
}
