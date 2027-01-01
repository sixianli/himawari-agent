import XCTest

@MainActor
final class ApprovalsTests: XCTestCase {
    private static let readableContrast = 4.5
    private let module = "HimawariManage"
    private let agentCardTitle = "Claude Code 送来 3 条记忆"
    private let projectAsk = "Claude Code 想放一个项目的笔记进来"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheListSwitchesBetweenWaitingAndHandled() {
        let app = DemoApp.launch("17-today-more-1-approvals")
        let card = firstCard(in: app)
        app.buttons[SourceText.zh(module, "approval.segment.handled")].firstMatch.tap()
        let approved = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, "approval.status.approved"))).firstMatch
        XCTAssertTrue(approved.waitForExistence(timeout: 5), "switching to handled did not list what was already decided")
        XCTAssertFalse(card.exists, "switching to handled still lists what is waiting")
        waitingSegment(in: app).tap()
        XCTAssertTrue(card.waitForExistence(timeout: 5), "switching back did not list what is waiting again")
    }

    func testOpeningARequestShowsWhyHimawariIsAsking() {
        let app = DemoApp.launch("next-3-her-approvals")
        firstCard(in: app).tap()
        let why = app.staticTexts[SourceText.zh(module, "approval.why")].firstMatch
        XCTAssertTrue(why.waitForExistence(timeout: 5), "opening the request did not show why Himawari is asking")
        let back = app.navigationBars.buttons.element(boundBy: 0)
        XCTAssertTrue(back.waitForExistence(timeout: 5), "the request page has no back button")
        back.tap()
        XCTAssertTrue(waitingSegment(in: app).waitForExistence(timeout: 5), "going back from the request did not return to the waiting list")
        XCTAssertTrue(firstCard(in: app).exists, "the alarm request is gone from the waiting list after going back")
    }

    func testAnAnswerThatCannotBeSentStaysInTheListAndSaysWhy() {
        let app = DemoApp.launch("next-20-her-approvals-offline")
        let card = firstCard(in: app)
        let confirm = app.buttons["定好"].firstMatch
        let notice = app.staticTexts["answer-not-done"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "the card has no button to agree")
        XCTAssertFalse(notice.exists, "a failure shows before anything was answered")
        confirm.tap()
        XCTAssertTrue(notice.waitForExistence(timeout: 5), "the list does not say that the answer was not sent")
        XCTAssertEqual(notice.label, SourceText.zh(module, "actions.notSent"))
        XCTAssertTrue(card.exists, "a request whose answer was not sent left the list")
    }

    func testAnAnswerHimawariRefusedDoesNotBlameTheNetwork() {
        let app = DemoApp.launch("next-20-her-approvals-refused")
        let card = firstCard(in: app)
        let confirm = app.buttons["定好"].firstMatch
        let notice = app.staticTexts["answer-not-done"].firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "the card has no button to agree")
        XCTAssertFalse(notice.exists, "a failure shows before anything was answered")
        confirm.tap()
        XCTAssertTrue(notice.waitForExistence(timeout: 5), "the list does not say that the answer was refused")
        XCTAssertEqual(notice.label, SourceText.zh(module, "actions.refused"))
        XCTAssertTrue(card.exists, "a request whose answer was refused left the list")
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = "answer-refused"
        picture.lifetime = .keepAlways
        add(picture)
    }

    func testAnAnswerThatCannotBeSentKeepsTheRequestPageOpen() {
        let app = DemoApp.launch("next-20-her-approvals-offline")
        firstCard(in: app).tap()
        let confirm = app.buttons["定好"].firstMatch
        let notice = app.staticTexts["answer-not-done"].firstMatch
        let why = app.staticTexts[SourceText.zh(module, "approval.why")].firstMatch
        XCTAssertTrue(why.waitForExistence(timeout: 5), "the request did not open")
        XCTAssertFalse(notice.exists, "a failure shows before anything was answered")
        confirm.tap()
        XCTAssertTrue(notice.waitForExistence(timeout: 5), "the request page does not say that the answer was not sent")
        XCTAssertTrue(why.exists, "the page closed although the answer was not sent")
        XCTAssertTrue(confirm.isEnabled, "the answer can't be tried again")
    }

    func testAListThatCouldNotBeReadSaysSoInsteadOfNothingWaiting() {
        let app = DemoApp.launch("next-20-her-approvals-unread")
        let retry = app.buttons["再试一次"].firstMatch
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "approval.unread")].firstMatch.waitForExistence(timeout: 10), "the page does not say that it could not be read")
        XCTAssertTrue(retry.exists, "there is no way to try again")
        XCTAssertFalse(app.staticTexts[SourceText.zh(module, "approval.empty")].exists, "a list that was not read is called empty")
        XCTAssertFalse(waitingSegment(in: app).exists, "a list that was not read shows how many wait")
        handledSegment(in: app).tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 5), "the handled list does not say that it could not be read")
        XCTAssertFalse(app.staticTexts[SourceText.zh(module, "approval.handled.empty")].exists, "a handled list that was not read is called empty")
    }

    func testAnAnswerThatWasSentClosesThePageAndTakesTheCardAway() throws {
        let app = DemoApp.launch("next-3-her-approvals")
        let card = firstCard(in: app)
        let before = try waitingCount(in: app)
        for range in ["allowance.once", "allowance.thisTask", "allowance.always"].map({ SourceText.zh(module, $0) }) {
            XCTAssertTrue(app.buttons[range].firstMatch.exists, "the alarm request does not offer \(range)")
            XCTAssertLessThanOrEqual(range.count, 5, "\(range) is cut off when four choices share the row")
        }
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "只能")).firstMatch.exists, "a request with no choice still says there is none")
        card.tap()
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "approval.why")].firstMatch.waitForExistence(timeout: 5), "the request did not open")
        app.buttons["定好"].firstMatch.tap()
        XCTAssertTrue(waitingSegment(in: app).waitForExistence(timeout: 5), "the page did not close after the answer was sent")
        XCTAssertTrue(card.waitForNonExistence(timeout: 5), "the answered request is still waiting")
        XCTAssertEqual(try waitingCount(in: app), before - 1, "answering did not lower the number by one")
        XCTAssertFalse(app.staticTexts["answer-not-done"].exists, "a failure shows although the answer was sent")
    }

    func testANotificationOpensTheRequestItIsAboutAndGoingBackStaysOnTheList() {
        let app = DemoApp.launch("next-20-her-approval-from-push")
        let title = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "牙医复诊")).firstMatch
        let why = app.staticTexts[SourceText.zh(module, "approval.why")].firstMatch
        XCTAssertTrue(why.waitForExistence(timeout: 10), "the notification did not lead to a request")
        XCTAssertTrue(title.exists, "the notification led to another request than its own")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(waitingSegment(in: app).waitForExistence(timeout: 5), "going back did not show the waiting list")
        XCTAssertTrue(firstCard(in: app).exists, "the waiting list is empty after going back")
        XCTAssertFalse(why.waitForExistence(timeout: 3), "the request opened again by itself after going back")
    }

    func testAnAgentsMemoriesAreOneCardThatCanBeSavedInPartAndAskedAgain() throws {
        let app = DemoApp.launch("next-15-her-waiting")
        let card = button(startingWith: agentCardTitle, in: app)
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the memories one agent sent are not one card")
        let before = try waitingCount(in: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(card, in: app), "the agent's card can't be scrolled into view")

        let save = app.buttons["waiting-agent-save"]
        XCTAssertTrue(DemoApp.tap(card, until: save), "opening the card did not list what the agent sent")
        XCTAssertEqual(save.label, "存下 3 条", "not every memory is picked at first")
        for text in ["报销单用公司给的模板", "正在学做拉花"] {
            let row = app.buttons[text]
            XCTAssertTrue(row.waitForExistence(timeout: 5), "“\(text)” is not listed")
            XCTAssertTrue(row.isSelected, "“\(text)” is not picked at first")
            row.tap()
            XCTAssertFalse(row.isSelected, "tapping “\(text)” did not leave it out")
        }
        XCTAssertEqual(save.label, "存下 1 条", "the button does not count what is still picked")
        save.tap()

        XCTAssertTrue(card.waitForNonExistence(timeout: 10), "the card is still waiting after it was answered")
        XCTAssertEqual(try waitingCount(in: app), before - 1, "answering one card did not lower the number by one")

        handledSegment(in: app).tap()
        let batch = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "存下 1 条，2 条没要")).firstMatch
        XCTAssertTrue(batch.waitForExistence(timeout: 5), "the answered batch is not under handled with what was saved and what was not")
        let reopen = app.buttons["handled-batch-reopen"]
        XCTAssertTrue(DemoApp.tap(batch, until: reopen), "the handled batch does not open")
        XCTAssertTrue(app.staticTexts["下周去大阪出差，住难波附近"].exists, "the handled batch does not list what was saved")
        XCTAssertTrue(app.staticTexts["正在学做拉花"].exists, "the handled batch does not list what was left out")
        let confirm = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "撤销，重新选", "handled-batch-reopen")).firstMatch
        XCTAssertTrue(DemoApp.tap(reopen, until: confirm), "undoing does not ask first")
        confirm.tap()

        XCTAssertTrue(batch.waitForNonExistence(timeout: 10), "the batch is still handled after undoing")
        waitingSegment(in: app).tap()
        XCTAssertTrue(card.waitForExistence(timeout: 5), "undoing did not bring the whole card back")
        XCTAssertEqual(try waitingCount(in: app), before, "undoing did not bring the number back")
    }

    func testAProjectsFirstNotesAreOneCardAndTheAnswerIsUnderHandled() throws {
        let app = DemoApp.launch("next-15-her-waiting")
        let ask = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", projectAsk)).firstMatch
        let before = try waitingCount(in: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(ask, in: app), "a new project's notes are not a card")
        let approve = app.buttons["放进来"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(approve, in: app), "the project card has no button to let the notes in")
        approve.tap()
        XCTAssertTrue(ask.waitForNonExistence(timeout: 10), "the project card is still waiting after it was answered")
        XCTAssertEqual(try waitingCount(in: app), before - 1, "answering the project card did not lower the number by one")
        XCTAssertTrue(button(startingWith: agentCardTitle, in: app).exists, "answering the project card also took the memories card away")
        let handled = handledSegment(in: app)
        let bar = app.navigationBars.firstMatch
        for _ in 0..<10 where !(handled.exists && handled.frame.minY >= bar.frame.maxY) {
            DemoApp.drag(app, contentUp: false)
        }
        XCTAssertGreaterThanOrEqual(handled.frame.minY, bar.frame.maxY, "the handled segment stays under the title bar")
        attachScreenshot("the list after answering the project card", app: app)
        handled.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { handled.isSelected }, "tapping the handled segment did not switch to it: \(handled.frame) under \(bar.frame)")
        attachScreenshot("the handled list after answering the project card", app: app)
        let answered = app.buttons.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "大阪行程", "放进来了")).firstMatch
        XCTAssertTrue(answered.waitForExistence(timeout: 5), "the answered project is not under handled")
    }

    func testWithoutAnythingFromAgentsOnlyHimawarisOwnRequestsWait() throws {
        let app = DemoApp.launch("next-3-her-approvals")
        XCTAssertTrue(waitingSegment(in: app).waitForExistence(timeout: 10), "the waiting list did not open")
        XCTAssertGreaterThan(try waitingCount(in: app), 0, "Himawari's own requests are not counted")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "送来")).firstMatch.exists, "a card for memories shows although no agent sent any")
        XCTAssertFalse(app.buttons["放进来"].exists, "a card for project notes shows although no agent asked")
    }

    func testAnAgentsPageLeadsToWhatItSavedAndUndoingABatchEmptiesIt() throws {
        let app = DemoApp.launch("next-15-her-agent")
        let saved = app.buttons["agent-saved-memories"]
        XCTAssertTrue(saved.waitForExistence(timeout: 10), "the agent's page has no row for the memories it saved")
        XCTAssertTrue(saved.label.contains("2"), "the row does not count the two saved memories: \(saved.label)")
        let memory = app.buttons["写代码时喜欢先写测试"]
        XCTAssertTrue(DemoApp.tap(saved, until: memory), "the row did not open what the agent saved")
        XCTAssertFalse(app.buttons["周三下午不开会"].exists, "a memory the owner did not want is listed as saved")
        let undo = app.buttons["agent-batch-undo"]
        let confirm = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "撤销这批", "agent-batch-undo")).firstMatch
        XCTAssertTrue(DemoApp.tap(undo, until: confirm), "undoing a batch does not ask first")
        confirm.tap()
        XCTAssertTrue(app.staticTexts["还没有它存下的记忆"].waitForExistence(timeout: 10), "undoing the only batch did not empty the list")
        XCTAssertFalse(memory.exists, "an undone memory is still listed")
    }

    func testAnAgentsPageSwitchesOnlyProjectsAlreadyAnswered() throws {
        let app = DemoApp.launch("next-15-her-agent")
        let project = app.switches.matching(NSPredicate(format: "label CONTAINS %@", "旧博客")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 10), "the approved project has no switch")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(project, in: app), "the project's switch can't be scrolled into view")
        XCTAssertEqual(project.value as? String, "1", "the approved project is not on")
        XCTAssertFalse(app.switches.matching(NSPredicate(format: "label CONTAINS %@", "大阪行程")).firstMatch.exists, "a project that still waits for an answer already has a switch")
        XCTAssertTrue(DemoApp.flip(project, to: "0"), "turning the project off did not stick")
        XCTAssertTrue(DemoApp.flip(project, to: "1"), "turning the project back on did not stick")
    }

    func testThePagesForWhatAgentsSendScrollToTheirLastLineAtTheLargestTextSize() throws {
        for (scene, last) in [("next-15-her-waiting", "放进来"), ("next-15-her-agent-memories", "撤销这批"), ("next-15-her-agent", "agent-revoke")] {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            let row = app.buttons.matching(NSPredicate(format: "label == %@ OR identifier == %@", last, last)).firstMatch
            XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 10), "\(scene) did not open its page")
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(row, in: app, swipes: 20), "\(scene) can't be scrolled to “\(last)” at the largest text size")
        }
    }

    func testTheTwoAnswersEachTakeAWholeRowAtTheLargestTextSize() {
        let pairs = [
            ("next-19-chat-held-file", SourceText.zh(module, "approval.confirm"), SourceText.zh(module, "approval.deny")),
            ("17-today-more-2-detail", "定好", SourceText.zh(module, "approval.deny")),
        ]
        for (scene, main, other) in pairs {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            let (yes, no) = (answer(main, in: app), answer(other, in: app))
            XCTAssertTrue(yes.waitForExistence(timeout: 10) && no.exists, "\(scene) does not show both answers")
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(no, in: app, swipes: 20), "\(scene): “\(other)” can't be scrolled into view")
            attachScreenshot("\(scene) answers at the largest text size", app: app)
            let window = app.windows.firstMatch.frame
            XCTAssertLessThanOrEqual(yes.frame.maxY, no.frame.minY, "\(scene): the two answers share a row: \(yes.frame) \(no.frame)")
            for button in [yes, no] {
                XCTAssertGreaterThan(button.frame.width, window.width * 0.7, "\(scene): “\(button.label)” does not take the whole row: \(button.frame)")
            }
            app.terminate()
        }
    }

    func testTheTwoAnswersShareARowAtTheStandardTextSize() {
        let app = DemoApp.launch("next-19-chat-held-file")
        let (yes, no) = (answer(SourceText.zh(module, "approval.confirm"), in: app), answer(SourceText.zh(module, "approval.deny"), in: app))
        XCTAssertTrue(yes.waitForExistence(timeout: 10) && no.exists, "the card does not show both answers")
        XCTAssertEqual(yes.frame.midY, no.frame.midY, accuracy: 1, "the two answers do not share a row: \(yes.frame) \(no.frame)")
        XCTAssertLessThanOrEqual(no.frame.maxX, yes.frame.minX, "agreeing is not on the right: \(yes.frame) \(no.frame)")
    }

    private func answer(_ name: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@ OR identifier == %@", name, name)).firstMatch
    }

    func testPressingTheLoginButtonWhileTheLivePictureChangesOpensTheLoginForm() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        let signIn = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 10), "the chat shows no hand-over card offering to type the login")
        XCTAssertTrue(app.staticTexts["登录 sign-in.example.com"].exists, "the card does not say what it waits for")
        for repeated in [SourceText.zh("HimawariChat", "process.waiting"), SourceText.zh("HimawariChat", "browser.live.waiting")] {
            XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", repeated)).firstMatch.exists, "the chat says again beside the card: \(repeated)")
        }
        let username = app.textFields["passwordCard.username"].firstMatch
        XCTAssertFalse(username.exists, "the login form is open before anyone pressed the button")
        attachScreenshot("hand-over card before pressing", app: app)
        XCTAssertTrue(onePress(on: signIn, opens: username), "the live picture changed under the finger and the press was lost")
        attachScreenshot("login form opened by a press during live pictures", app: app)
    }

    func testPressingTheLoginButtonWhileTheStepLeavesWaitingOpensTheLoginForm() {
        let app = DemoApp.launch("next-20-chat-hand-over-step-moves")
        let signIn = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(signIn.waitForExistence(timeout: 10), "the chat shows no hand-over card offering to type the login")
        XCTAssertTrue(onePress(on: signIn, opens: app.textFields["passwordCard.username"].firstMatch), "the step left waiting under the finger and the press was lost")
    }

    func testTheMainButtonStaysReadableWhileTheLoginFormIsStillEmpty() {
        for appearance in ["light", "dark"] {
            let app = DemoApp.launch("next-20-chat-hand-over-live", appearance: appearance)
            let fill = app.buttons["passwordCard.go"].firstMatch
            XCTAssertTrue(DemoApp.tap(app.buttons["handOver.signIn"].firstMatch, until: fill), "\(appearance): the login form did not open")
            XCTAssertFalse(fill.isEnabled, "\(appearance): the login form can be sent before anything was typed")
            XCTAssertTrue(waitUntilStill(fill), "\(appearance): the login form kept moving")
            attachScreenshot("login form with its main button off, \(appearance)", app: app)
            let window = app.windows.firstMatch
            let label = fill.frame.insetBy(dx: fill.frame.height / 2, dy: fill.frame.height / 6)
            XCTAssertTrue(window.frame.contains(label), "\(appearance): the main button is off the screen: \(fill.frame)")
            let pixels = window.screenshot().image.cgImage.flatMap { ScreenPixels($0, pointWidth: window.frame.width) }
            let contrast = pixels?.weakestMark(in: label, ignoringEdges: true) ?? 1
            print("UI_TEST_DETAIL main button off \(appearance) contrast=\(contrast)")
            XCTAssertGreaterThanOrEqual(contrast, Self.readableContrast, "\(appearance): the words on the main button cannot be read while it is off")
            app.terminate()
        }
    }

    private func waitUntilStill(_ element: XCUIElement) -> Bool {
        var last = element.frame
        return DemoApp.waitUntil(timeout: 5) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
            defer { last = element.frame }
            return element.frame == last
        }
    }

    func testTheAnswerButtonsStandOnTopOfEachOtherWhenTheTextIsLargestAndSideBySideOtherwise() {
        for (size, stacked) in [(DemoApp.largestText, true), (nil, false)] {
            let app = DemoApp.launch("next-20-chat-hand-over-live", textSize: size)
            let confirm = app.buttons["handOver.signIn"].firstMatch
            let decline = app.buttons["handOver.decline"].firstMatch
            XCTAssertTrue(confirm.waitForExistence(timeout: 10) && decline.exists, "the hand-over card has no buttons")
            attachScreenshot("the hand-over card, text size \(size ?? "standard")", app: app)
            for button in [confirm, decline] {
                XCTAssertGreaterThan(button.frame.width, button.frame.height, "“\(button.label)” is squeezed until each character has its own line")
            }
            if stacked {
                XCTAssertLessThanOrEqual(confirm.frame.maxY, decline.frame.minY, "the buttons still share one line at the largest text")
            } else {
                XCTAssertEqual(confirm.frame.midY, decline.frame.midY, accuracy: 1, "the buttons are not on one line at the standard text size")
            }
            app.terminate()
        }
    }

    func testPressingTakeOverWhileTheLivePictureChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-take-over")
        XCTAssertFalse(app.buttons["handOver.signIn"].firstMatch.exists, "a step that needs no password asks for one")
        openLiveBrowser(in: app, pressing: app.buttons["handOver.takeOver"].firstMatch)
    }

    func testPressingTheLivePictureWhileItChangesOpensTheLiveBrowser() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        openLiveBrowser(in: app, pressing: app.buttons["browser.live.preview"].firstMatch)
        XCTAssertTrue(app.buttons["chat.stop"].firstMatch.isHittable, "the page offers no stop while Himawari waits for the owner")
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.watching"].firstMatch.label.contains(SourceText.zh("HimawariChat", "browser.live.waiting")), "the page does not say Himawari is waiting for the owner")
        attachScreenshot("the page above the card Himawari waits on", app: app)
        XCTAssertTrue(app.buttons.matching(identifier: "handOver.signIn").allElementsBoundByIndex.contains { $0.isHittable }, "the page took away typing the login")
        let input = app.descendants(matching: .any)["chat.input"].firstMatch
        input.tap()
        input.typeText("13:00")
        XCTAssertTrue(app.buttons["chat.stopBesideSend"].firstMatch.isHittable, "typing to Himawari took the stop away")
        XCTAssertTrue((input.value as? String)?.contains("13:00") == true, "the owner cannot type while watching the browser")
        attachScreenshot("the page above the words the owner types", app: app)
        let page = app.descendants(matching: .any)["browser.live.page"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 5), "the page the owner watches is not there to touch")
        page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
        XCTAssertTrue(app.descendants(matching: .any)["browser.live.driving"].firstMatch.waitForExistence(timeout: 5), "a finger on the page in the chat did not reach it")
        app.buttons["browser.live.close"].firstMatch.tap()
        XCTAssertTrue(app.buttons["browser.live.close"].firstMatch.waitForNonExistence(timeout: 5), "putting the page away left it open")
        XCTAssertTrue((input.value as? String)?.contains("13:00") == true, "putting the page away lost what the owner typed")
    }

    func testPressingTheWorkingRowWhileItsLivePictureAppearsOpensThisRoundsSteps() {
        let app = DemoApp.launch("next-20-chat-browser-starts")
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the working row cannot be tapped")
        let picture = app.buttons["browser.live.preview"].firstMatch
        XCTAssertFalse(picture.exists, "the browser picture is there before the browser started")
        let steps = app.navigationBars[SourceText.zh("HimawariChat", "process.sheet.title")]
        XCTAssertTrue(onePress(on: row, opens: steps), "the live picture appeared under the finger and the press was lost")
    }

    private func onePress(on target: XCUIElement, opens page: XCUIElement) -> Bool {
        let longerThanTheFirstPicture: TimeInterval = 0.6
        return DemoApp.singlePressSeconds(target, for: longerThanTheFirstPicture, until: page, patience: 10) != nil
    }

    private func openLiveBrowser(in app: XCUIApplication, pressing target: XCUIElement) {
        XCTAssertTrue(target.waitForExistence(timeout: 10), "the chat does not show \(target)")
        let close = app.buttons["browser.live.close"].firstMatch
        XCTAssertFalse(close.exists, "the live browser is open before anyone pressed")
        XCTAssertTrue(onePress(on: target, opens: close), "the live picture changed under the finger and the press was lost")
    }

    private func firstCard(in app: XCUIApplication) -> XCUIElement {
        let card = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "用 Himawari 的闹钟")).firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the waiting list does not show the alarm request")
        return card
    }

    private func button(startingWith text: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text)).firstMatch
    }

    private func handledSegment(in app: XCUIApplication) -> XCUIElement {
        app.buttons[SourceText.zh(module, "approval.segment.handled")].firstMatch
    }

    private func waitingSegment(in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label MATCHES %@", NSRegularExpression.escapedPattern(for: waitingPrefix) + "[0-9]+")).firstMatch
    }

    private var waitingPrefix: String {
        SourceText.zh(module, "approval.segment.pending").components(separatedBy: "%d")[0]
    }

    private func waitingCount(in app: XCUIApplication) throws -> Int {
        let segment = waitingSegment(in: app)
        XCTAssertTrue(segment.waitForExistence(timeout: 5), "the waiting list shows no number")
        return try XCTUnwrap(Int(segment.label.dropFirst(waitingPrefix.count)))
    }

    func testTappingANotificationBannerKeepsTheAppRunning() {
        addUIInterruptionMonitor(withDescription: "notification permission") { alert in
            for label in ["允许", "Allow"] where alert.buttons[label].exists {
                alert.buttons[label].tap()
                return true
            }
            return false
        }
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["HIMAWARI_E2E_LOCAL_NOTIFICATION"] = "1"
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "the app did not reach the foreground")
        app.tap()

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let predicate = NSPredicate(format: "label CONTAINS %@ OR identifier CONTAINS %@", "e2e-notification-tap", "e2e-notification-tap")
        let banner = springboard.descendants(matching: .any).matching(predicate).firstMatch
        let deadline = Date().addingTimeInterval(30)
        while !banner.exists && Date() < deadline {
            for label in ["允许", "Allow"] where springboard.alerts.buttons[label].exists {
                springboard.alerts.buttons[label].tap()
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }
        if !banner.exists { print("UI_NOTIFICATION_TREE " + springboard.debugDescription.replacingOccurrences(of: "\n", with: " | ")) }
        XCTAssertTrue(banner.exists, "the notification banner never appeared")
        banner.tap()

        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "the app is not running in the foreground after the notification was tapped")
        RunLoop.current.run(until: Date().addingTimeInterval(3))
        XCTAssertEqual(app.state, .runningForeground, "the app quit after the notification was tapped")
        XCTAssertTrue(app.windows.firstMatch.exists, "the app shows no window after the notification was tapped")
    }
}
