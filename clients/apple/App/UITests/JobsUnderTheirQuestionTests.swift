import XCTest

@MainActor
final class JobsUnderTheirQuestionTests: XCTestCase {
    private let module = "HimawariChat"
    private let oldQuestion = "依次打开 jal"
    private let newQuestion = "有什么新邮件吗？"
    private let newAnswer = "有 1 封要看"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testAnEarlierJobWaitingForYouStaysUnderItsOwnQuestionAndTheStripCountsIt() {
        let app = DemoApp.launch("next-23-jobs-waiting")
        let waiting = labelled("用浏览器打开 jal.co.jp", in: app)
        XCTAssertTrue(waiting.waitForExistence(timeout: 10), "the earlier job does not say it waits for the owner")
        XCTAssertFalse(labelled(SourceText.zh(module, "process.waiting"), in: app).exists, "a line above the card says again that it waits")
        assertBetweenTheQuestions(waiting, in: app)
        XCTAssertFalse(labelled(SourceText.zh(module, "process.preparing"), in: app).exists, "an answered question still says it is being prepared")
        XCTAssertTrue(strip(in: app).label.contains(count("background.waiting", 1)), "the strip does not count the waiting job: \(strip(in: app).label)")
        attachScreenshot("an earlier job waits for the owner", app: app)
    }

    func testAnEarlierJobStillGoingShowsOnlyThisStepUnderItsOwnQuestion() {
        let app = DemoApp.launch("next-23-jobs-working")
        let line = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the earlier job does not say what it is doing")
        XCTAssertTrue(line.label.contains(SourceText.zh(module, "process.again").replacingOccurrences(of: "%@", with: "打开 yodobashi.com")), "the line does not say it tries again: \(line.label)")
        XCTAssertTrue(line.label.contains("1:28"), "the line does not count from this step: \(line.label)")
        assertBetweenTheQuestions(line, in: app)
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "chat.process.inProgress").count, 1, "one job draws more than one line")
        attachScreenshot("an earlier job still going", app: app)
    }

    func testANewQuestionThatHasToWaitSaysItIsInLineAndNotThatItIsPreparing() {
        let app = DemoApp.launch("next-23-jobs-queued")
        let queued = labelled(SourceText.zh(module, "process.queued"), in: app)
        XCTAssertTrue(queued.waitForExistence(timeout: 10), "the new question does not say it is in line")
        XCTAssertGreaterThan(queued.frame.minY, labelled(newQuestion, in: app).frame.minY, "the line of the new question is not under it")
        XCTAssertFalse(labelled(SourceText.zh(module, "process.preparing"), in: app).exists, "a question in line says it is being prepared")
        attachScreenshot("the new question in line", app: app)
    }

    func testAJobThatFailedSaysWhyUnderItsOwnQuestionAndLeavesNoStrip() {
        let app = DemoApp.launch("next-23-jobs-failed")
        let failed = labelled(SourceText.zh(module, "process.failure.PI_MODEL_UNAVAILABLE"), in: app)
        XCTAssertTrue(failed.waitForExistence(timeout: 10), "the failed job does not say why")
        assertBetweenTheQuestions(failed, in: app)
        XCTAssertFalse(strip(in: app).exists, "the strip shows with nothing under way")
        attachScreenshot("an earlier job failed", app: app)
        let again = app.buttons[SourceText.zh(module, "process.retry")]
        XCTAssertEqual(app.buttons.matching(identifier: "process.retry").count, 1, "only the job that failed offers another try")
        XCTAssertTrue(again.exists, "the earlier job that failed cannot be tried again where it stands")
        let asked = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", oldQuestion)).count
        again.tap()
        let preparing = labelled(SourceText.zh(module, "process.preparing"), in: app)
        XCTAssertTrue(preparing.waitForExistence(timeout: 5), "trying again changed nothing")
        assertBetweenTheQuestions(preparing, in: app)
        XCTAssertFalse(failed.exists, "the job being tried again still says it failed")
        XCTAssertFalse(app.buttons.matching(identifier: "process.retry").firstMatch.exists, "the job being tried again still offers another try")
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", oldQuestion)).count, asked, "trying again added the question once more")
        attachScreenshot("an earlier job tried again", app: app)
    }

    func testAnAnswerThatComesLaterQuotesYourWordsAndAnOrdinaryAnswerDoesNot() {
        let finished = DemoApp.launch("next-23-jobs-finished")
        let result = finished.buttons.matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh(module, "process.done"))).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 10), "the finished job leaves nothing under its question")
        XCTAssertGreaterThanOrEqual(finished.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "用我登录着的浏览器")).count, 2, "the later answer does not quote the question it answers")
        XCTAssertFalse(strip(in: finished).exists, "the strip shows with nothing under way")
        attachScreenshot("an answer that came later", app: finished)
        finished.terminate()
        let ordinary = DemoApp.launch("04-chat")
        XCTAssertTrue(labelled("周五去大阪", in: ordinary).waitForExistence(timeout: 10), "the ordinary chat did not open")
        XCTAssertFalse(labelled(SourceText.zh(module, "process.done"), in: ordinary).exists, "an answer right under its question also says done")
    }

    func testTheStripOpensEveryJobAndStoppingOneLeavesTheOthersGoing() {
        let app = DemoApp.launch("next-23-jobs-several")
        let pill = strip(in: app)
        XCTAssertTrue(pill.waitForExistence(timeout: 10), "several jobs show no strip")
        XCTAssertTrue(pill.label.contains(count("background.waiting", 1)) && pill.label.contains(count("background.waiting.all", 3)), "the strip miscounts: \(pill.label)")
        attachScreenshot("several jobs at once", app: app)
        pill.tap()
        XCTAssertTrue(app.navigationBars[SourceText.zh(module, "tasks.door")].waitForExistence(timeout: 5), "tapping the strip opened nothing")
        attachScreenshot("every job on one page", app: app)
        let page = app.collectionViews.containing(.button, identifier: "background.job.title").firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 5), "the page lists no job")
        let stops = page.buttons.matching(identifier: "background.job.stop")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(stops.firstMatch, in: app), "no job can be stopped")
        stops.firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !page.buttons.matching(NSPredicate(format: "label CONTAINS %@", self.oldQuestion)).firstMatch.exists }, "the stopped job is still listed")
        let hotel = page.buttons.matching(identifier: "background.job.title").matching(NSPredicate(format: "label CONTAINS %@", "羽田附近")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(hotel, in: app), "stopping one job took another one away")
        hotel.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.navigationBars[SourceText.zh(self.module, "tasks.door")].exists }, "tapping a job's words did not go back to the chat")
        let stoppedWords = SourceText.zh(module, "process.stoppedAt").components(separatedBy: "%@")[0]
        XCTAssertTrue(labelled(stoppedWords, in: app).waitForExistence(timeout: 5), "the stopped job does not say so under its question")
        attachScreenshot("back at the question after stopping a job", app: app)
    }

    func testTheTasksButtonOpensWhatIsUnderWayNextAndDone() {
        let app = DemoApp.launch("next-23-jobs-several")
        let button = app.buttons["chat.tasks"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the chat has no tasks button")
        XCTAssertTrue(DemoApp.isFingerSized(button.frame.width) && DemoApp.isFingerSized(button.frame.height), "the tasks button is smaller than a fingertip: \(button.frame)")
        XCTAssertEqual(button.label, SourceText.zh(module, "tasks.door"), "the strip already says what waits, and the button says it again")
        let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
        XCTAssertFalse(button.frame.intersects(puck.frame), "the tasks button covers Himawari")
        let title = app.navigationBars[SourceText.zh(module, "tasks.door")]
        for (row, opened) in [("全部定时提醒", "定时提醒"), ("全部任务", "全部任务"), ("做过的事", "做过的事")] {
            button.tap()
            XCTAssertTrue(title.waitForExistence(timeout: 5), "one tap on the tasks button does not open the tasks page")
            let entry = app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(entry, in: app), "\(row) is not on the tasks page")
            entry.tap()
            XCTAssertTrue(app.navigationBars[opened].waitForExistence(timeout: 5), "two taps from the chat do not reach \(opened)")
            XCTAssertTrue(DemoApp.tap(app.navigationBars.buttons.firstMatch, until: title), "\(opened) cannot go back to the tasks page")
            app.navigationBars.buttons["完成"].firstMatch.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists && button.isHittable }, "the tasks page did not close")
        }
        for (row, opened) in [("记忆", "记忆"), ("照片和文件", "照片和文件")] {
            puck.tap()
            let entry = app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 5), "\(row) is not on the Himawari page")
            let done = app.navigationBars.buttons["完成"].firstMatch
            entry.tap()
            XCTAssertTrue(app.navigationBars[opened].waitForExistence(timeout: 5), "two taps from the chat do not reach \(opened)")
            XCTAssertTrue(DemoApp.tap(app.navigationBars.buttons.firstMatch, until: done), "\(opened) cannot go back to the Himawari page")
            done.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { button.isHittable }, "the Himawari page did not close")
        }
    }

    func testTheTasksPageListsMattersInTheOrderTheyHappen() {
        let app = DemoApp.launch("next-8-background-own")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the tasks page has no list")
        XCTAssertTrue(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "等你同意")).firstMatch.waitForExistence(timeout: 5), "what waits for the owner is not on the tasks page")
        attachScreenshot("the tasks page", app: app)
        for heading in [SourceText.zh(module, "background.underWay"), "接下来", SourceText.zh(module, "background.doneToday")] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.staticTexts[heading].firstMatch, in: app), "\(heading) is missing or above what comes before it")
        }
        let past = page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "做过的事")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(past, in: app), "what Himawari did is not at the end of the tasks page")
        XCTAssertTrue(past.label.contains("能撤的在这里撤"), "the last row does not say what it holds: \(past.label)")
        attachScreenshot("the end of the tasks page", app: app)
    }

    func testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber() {
        let chat = DemoApp.launch("next-8-background-none")
        let button = chat.buttons["chat.tasks"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the chat has no tasks button")
        XCTAssertEqual(button.label, SourceText.zh(module, "tasks.door"), "the button counts something although nothing waits")
        attachScreenshot("nothing waits", app: chat)
        chat.terminate()
        let app = DemoApp.launch("next-25-tasks-quiet")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(app.staticTexts["现在没有事"].firstMatch.waitForExistence(timeout: 10), "the tasks page does not say there is nothing")
        for absent in [SourceText.zh(module, "background.underWay"), "接下来", SourceText.zh(module, "background.doneToday")] {
            XCTAssertFalse(page.staticTexts[absent].exists, "\(absent) is an empty group")
        }
        XCTAssertFalse(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "等你同意")).firstMatch.exists, "something waits for the owner although nothing does")
        for row in ["全部定时提醒", "全部任务", "做过的事"] {
            XCTAssertTrue(page.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch.exists, "\(row) cannot be reached when nothing is going on")
        }
        attachScreenshot("nothing on the tasks page", app: app)
        app.terminate()
        let busy = DemoApp.launch("next-2-main")
        let counted = busy.buttons["chat.tasks"].firstMatch
        XCTAssertTrue(counted.waitForExistence(timeout: 10), "the chat has no tasks button")
        let waiting = SourceText.zh(module, "tasks.door.waiting").components(separatedBy: "%d")
        XCTAssertTrue(counted.label.hasPrefix(waiting[0]) && counted.label.hasSuffix(waiting[1]), "the button does not say how many wait: \(counted.label)")
        attachScreenshot("the button counts what waits", app: busy)
    }

    private func assertBetweenTheQuestions(_ line: XCUIElement, in app: XCUIApplication) {
        let old = labelled(oldQuestion, in: app).frame
        let new = labelled(newQuestion, in: app).frame
        let answer = labelled(newAnswer, in: app).frame
        XCTAssertGreaterThan(line.frame.minY, old.minY, "the line is above its own question")
        XCTAssertLessThan(line.frame.maxY, new.minY, "the line of the earlier job sits under the newer question")
        XCTAssertLessThan(new.minY, answer.minY, "the answer is above its question")
    }

    private func strip(in app: XCUIApplication) -> XCUIElement {
        app.buttons["chat.backgroundWork"].firstMatch
    }

    private func count(_ key: String, _ number: Int) -> String {
        SourceText.zh(module, key).replacingOccurrences(of: "%d", with: String(number))
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
