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

    func testAnEarlierJobWaitingForYouStaysUnderItsOwnQuestionAndTheTasksButtonCountsIt() {
        let app = DemoApp.launch("next-23-jobs-waiting")
        let waiting = labelled("用浏览器打开 jal.co.jp", in: app)
        XCTAssertTrue(waiting.waitForExistence(timeout: 10), "the earlier job does not say it waits for the owner")
        XCTAssertFalse(labelled(SourceText.zh(module, "process.waiting"), in: app).exists, "a line above the card says again that it waits")
        assertBetweenTheQuestions(waiting, in: app)
        XCTAssertFalse(labelled(SourceText.zh(module, "process.working"), in: app).exists, "an answered question still says it is being prepared")
        XCTAssertEqual(tasksButton(in: app).label, count("tasks.door.waiting", 1), "the tasks button does not count the waiting job")
        attachScreenshot("an earlier job waits for the owner", app: app)
    }

    func testAnEarlierJobStillGoingShowsOnlyThisStepUnderItsOwnQuestion() {
        let app = DemoApp.launch("next-23-jobs-working")
        let line = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the earlier job does not say what it is doing")
        XCTAssertTrue(line.label.contains(SourceText.zh(module, "process.again").replacingOccurrences(of: "%@", with: "打开 yodobashi.com")), "the line does not say it tries again: \(line.label)")
        XCTAssertTrue(line.label.contains("1:28"), "the line does not count from this step: \(line.label)")
        assertBetweenTheQuestions(line, in: app)
        XCTAssertEqual(tasksButton(in: app).label, count("tasks.door.working", 1), "the tasks button does not count the job under way")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "chat.process.inProgress").count, 1, "one job draws more than one line")
        attachScreenshot("an earlier job still going", app: app)
    }

    func testANewQuestionThatHasToWaitSaysItIsInLineAndNotThatItIsPreparing() {
        let app = DemoApp.launch("next-23-jobs-queued")
        let queued = labelled(SourceText.zh(module, "process.queued"), in: app)
        XCTAssertTrue(queued.waitForExistence(timeout: 10), "the new question does not say it is in line")
        XCTAssertGreaterThan(queued.frame.minY, labelled(newQuestion, in: app).frame.minY, "the line of the new question is not under it")
        XCTAssertFalse(labelled(SourceText.zh(module, "process.working"), in: app).exists, "a question in line says it is being prepared")
        XCTAssertEqual(tasksButton(in: app).label, SourceText.zh(module, "tasks.door"), "the tasks button counts questions being answered in the chat")
        attachScreenshot("the new question in line", app: app)
    }

    func testAJobThatFailedSaysWhyUnderItsOwnQuestionAndTheTasksButtonCountsNothing() {
        let app = DemoApp.launch("next-23-jobs-failed")
        let failed = labelled(SourceText.zh(module, "process.failure.PI_MODEL_UNAVAILABLE"), in: app)
        XCTAssertTrue(failed.waitForExistence(timeout: 10), "the failed job does not say why")
        assertBetweenTheQuestions(failed, in: app)
        XCTAssertEqual(tasksButton(in: app).label, SourceText.zh(module, "tasks.door"), "the tasks button counts something with nothing under way")
        attachScreenshot("an earlier job failed", app: app)
        let again = app.buttons[SourceText.zh(module, "process.retry")]
        XCTAssertEqual(app.buttons.matching(identifier: "process.retry").count, 1, "only the job that failed offers another try")
        XCTAssertTrue(again.exists, "the earlier job that failed cannot be tried again where it stands")
        let asked = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", oldQuestion)).count
        again.tap()
        let preparing = labelled(SourceText.zh(module, "process.working"), in: app)
        XCTAssertTrue(preparing.waitForExistence(timeout: 5), "trying again changed nothing")
        assertBetweenTheQuestions(preparing, in: app)
        XCTAssertFalse(failed.exists, "the job being tried again still says it failed")
        XCTAssertFalse(app.buttons.matching(identifier: "process.retry").firstMatch.exists, "the job being tried again still offers another try")
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", oldQuestion)).count, asked, "trying again added the question once more")
        attachScreenshot("an earlier job tried again", app: app)
    }

    func testAnAnswerThatComesLaterQuotesYourWordsAndAnOrdinaryAnswerDoesNot() {
        let finished = DemoApp.launch("next-23-jobs-finished")
        let result = finished.buttons["chat.answeredBelow"].firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 10), "nothing under the question says where its answer is")
        XCTAssertGreaterThanOrEqual(finished.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "用我登录着的浏览器")).count, 2, "the later answer does not quote the question it answers")
        XCTAssertEqual(tasksButton(in: finished).label, SourceText.zh(module, "tasks.door"), "the tasks button counts something with nothing under way")
        attachScreenshot("an answer that came later", app: finished)
        finished.terminate()
        let ordinary = DemoApp.launch("04-chat")
        XCTAssertTrue(labelled("周五去大阪", in: ordinary).waitForExistence(timeout: 10), "the ordinary chat did not open")
        XCTAssertFalse(ordinary.buttons["chat.answeredBelow"].exists, "an answer right under its question also says it is further down")
    }

    func testTheTasksPageShowsEveryJobAndStoppingOneLeavesTheOthersGoing() {
        let app = DemoApp.launch("next-23-jobs-several")
        openTasks(in: app)
        attachScreenshot("every job on one page", app: app)
        let page = app.collectionViews.containing(.button, identifier: "background.job.title").firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 5), "the page lists no job")
        let stops = page.buttons.matching(identifier: "background.job.stop")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(stops.firstMatch, in: app), "no job can be stopped")
        XCTAssertTrue(DemoApp.isFingerSized(stops.firstMatch.frame.width) && DemoApp.isFingerSized(stops.firstMatch.frame.height), "the stop button is smaller than a fingertip: \(stops.firstMatch.frame)")
        let jobs = page.buttons.matching(identifier: "background.job.title")
        stops.matching(NSPredicate(format: "label CONTAINS %@", oldQuestion)).firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !jobs.matching(NSPredicate(format: "label CONTAINS %@", self.oldQuestion)).firstMatch.exists }, "the stopped job is still listed")
        let hotel = jobs.matching(NSPredicate(format: "label CONTAINS %@", "羽田附近")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(hotel, in: app), "stopping one job took another one away")
        hotel.tap()
        let words = app.collectionViews.containing(.button, identifier: "background.job.line").buttons["background.job.title"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5), "tapping a job does not open its page")
        attachScreenshot("one job", app: app)
        words.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.tasksButton(in: app).isHittable }, "tapping a job's words did not go back to the chat")
        let stoppedWords = SourceText.zh(module, "process.stoppedAt").components(separatedBy: "%@")[0]
        XCTAssertTrue(labelled(stoppedWords, in: app).waitForExistence(timeout: 5), "the stopped job does not say so under its question")
        attachScreenshot("back at the question after stopping a job", app: app)
    }

    func testTheTasksButtonStandsLeftOfTheInputAndLeavesWhileTyping() {
        let app = DemoApp.launch("next-31-chat-busy")
        let button = tasksButton(in: app)
        let input = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10) && input.exists, "the chat has no tasks button or no input")
        XCTAssertTrue(DemoApp.isFingerSized(button.frame.width) && DemoApp.isFingerSized(button.frame.height), "the tasks button is smaller than a fingertip: \(button.frame)")
        XCTAssertLessThan(button.frame.maxX, input.frame.minX, "the tasks button is not on the left of the input")
        XCTAssertTrue(button.frame.minY < input.frame.maxY && input.frame.minY < button.frame.maxY, "the tasks button is not on the same line as the input: \(button.frame) \(input.frame)")
        XCTAssertGreaterThan(button.frame.minX, app.windows.firstMatch.frame.minX, "the tasks button runs off the screen")
        let narrow = input.frame.width
        input.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input shows no keyboard")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !button.exists && input.frame.width > narrow }, "the tasks button keeps its room while typing")
        attachScreenshot("typing", app: app)
        let start = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: app.windows.firstMatch.frame.height * 0.65)))
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.keyboards.firstMatch.exists && button.isHittable }, "the tasks button does not come back when the keyboard goes away")
    }

    func testTheTasksButtonOpensWhatIsUnderWayNextAndDone() {
        let app = DemoApp.launch("next-31-chat-busy")
        let title = app.navigationBars[SourceText.zh(module, "tasks.door")]
        for (door, opened) in [("tasks.ahead", "接下来"), ("tasks.past", "以前的")] {
            openTasks(in: app)
            let entry = app.collectionViews.buttons[door].firstMatch
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(entry, in: app), "\(door) is not on the tasks page")
            entry.tap()
            XCTAssertTrue(app.navigationBars[opened].waitForExistence(timeout: 5), "two taps from the chat do not reach \(opened)")
            attachScreenshot(opened, app: app)
            XCTAssertTrue(DemoApp.tap(app.navigationBars.buttons.firstMatch, until: title), "\(opened) cannot go back to the tasks page")
            app.navigationBars.buttons["完成"].firstMatch.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists && self.tasksButton(in: app).isHittable }, "the tasks page did not close")
        }
        let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
        for (row, opened) in [("记忆", "记忆"), ("照片和文件", "照片和文件")] {
            puck.tap()
            let entry = app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", row)).firstMatch
            XCTAssertTrue(entry.waitForExistence(timeout: 5), "\(row) is not on the Himawari page")
            let done = app.navigationBars.buttons["完成"].firstMatch
            entry.tap()
            XCTAssertTrue(app.navigationBars[opened].waitForExistence(timeout: 5), "two taps from the chat do not reach \(opened)")
            XCTAssertTrue(DemoApp.tap(app.navigationBars.buttons.firstMatch, until: done), "\(opened) cannot go back to the Himawari page")
            done.tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.tasksButton(in: app).isHittable }, "the Himawari page did not close")
        }
    }

    func testProbe280None() {
        for scene in ["next-31-chat-busy", "next-5-chat-rich"].prefix(1) {
            let app = DemoApp.launch(scene, arguments: ["-PuckProbe", "none"])
            let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
            _ = puck.waitForExistence(timeout: 10)
            let done = app.navigationBars.buttons["完成"].firstMatch
            var missed = 0
            for round in 0..<14 {
                let hittable = puck.isHittable
                puck.tap()
                let opened = done.waitForExistence(timeout: 4)
                print("UI_PROBE None \(round) hittable=\(hittable) opened=\(opened)")
                if opened {
                    done.tap()
                    _ = done.waitForNonExistence(timeout: 5)
                } else {
                    missed += 1
                    attachScreenshot("None-\(round)", app: app)
                }
                let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 61)), withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            print("UI_PROBE None missed=\(missed)")
        }
        XCTFail("probe")
    }

    func testProbe280Shape() {
        for scene in ["next-31-chat-busy", "next-5-chat-rich"].prefix(1) {
            let app = DemoApp.launch(scene, arguments: ["-PuckProbe", "shape"])
            let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
            _ = puck.waitForExistence(timeout: 10)
            let done = app.navigationBars.buttons["完成"].firstMatch
            var missed = 0
            for round in 0..<14 {
                let hittable = puck.isHittable
                puck.tap()
                let opened = done.waitForExistence(timeout: 4)
                print("UI_PROBE Shape \(round) hittable=\(hittable) opened=\(opened)")
                if opened {
                    done.tap()
                    _ = done.waitForNonExistence(timeout: 5)
                } else {
                    missed += 1
                    attachScreenshot("Shape-\(round)", app: app)
                }
                let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 61)), withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            print("UI_PROBE Shape missed=\(missed)")
        }
        XCTFail("probe")
    }

    func testProbe280Point() {
        for scene in ["next-31-chat-busy", "next-5-chat-rich"].prefix(1) {
            let app = DemoApp.launch(scene, arguments: ["-PuckProbe", "point"])
            let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
            _ = puck.waitForExistence(timeout: 10)
            let done = app.navigationBars.buttons["完成"].firstMatch
            var missed = 0
            for round in 0..<14 {
                let hittable = puck.isHittable
                puck.tap()
                let opened = done.waitForExistence(timeout: 4)
                print("UI_PROBE Point \(round) hittable=\(hittable) opened=\(opened)")
                if opened {
                    done.tap()
                    _ = done.waitForNonExistence(timeout: 5)
                } else {
                    missed += 1
                    attachScreenshot("Point-\(round)", app: app)
                }
                let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 61)), withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            print("UI_PROBE Point missed=\(missed)")
        }
        XCTFail("probe")
    }

    func testProbe280Both() {
        for scene in ["next-31-chat-busy", "next-5-chat-rich"].prefix(1) {
            let app = DemoApp.launch(scene, arguments: ["-PuckProbe", "both"])
            let puck = app.buttons[SourceText.zh(module, "chat.herPage")].firstMatch
            _ = puck.waitForExistence(timeout: 10)
            let done = app.navigationBars.buttons["完成"].firstMatch
            var missed = 0
            for round in 0..<14 {
                let hittable = puck.isHittable
                puck.tap()
                let opened = done.waitForExistence(timeout: 4)
                print("UI_PROBE Both \(round) hittable=\(hittable) opened=\(opened)")
                if opened {
                    done.tap()
                    _ = done.waitForNonExistence(timeout: 5)
                } else {
                    missed += 1
                    attachScreenshot("Both-\(round)", app: app)
                }
                let from = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
                from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: 61)), withVelocity: .slow, thenHoldForDuration: 0.3)
            }
            print("UI_PROBE Both missed=\(missed)")
        }
        XCTFail("probe")
    }

    func testTheTasksPageListsMattersInTheOrderTheyHappenAndEachKindLooksItsOwnWay() {
        let app = DemoApp.launch("next-31-tasks-waiting")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.staticTexts["等你点头"].firstMatch.waitForExistence(timeout: 10), "what waits for the owner is not on the tasks page")
        XCTAssertTrue(page.buttons["同意发出"].firstMatch.exists && page.buttons["不发"].firstMatch.exists, "the letter cannot be answered where it is asked")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(page.buttons["现在办"].firstMatch, in: app), "what became possible is not asked on the tasks page")
        let job = page.buttons["background.job.title"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(job, in: app), "the job under way is not after what waits")
        XCTAssertTrue(job.label.contains("找羽田附近的酒店") && job.label.contains("在比 6 家的价格"), "the job does not say what it is and what it is doing now: \(job.label)")
        XCTAssertFalse(job.label.contains("$") || job.label.contains("美元"), "the job card says what it cost: \(job.label)")
        let news = page.buttons["timer-slot-day-news"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(news, in: app), "what comes next is not after what is under way")
        XCTAssertTrue(news.label.contains("AI 新闻简报") && news.label.contains("每天"), "the timer does not say its name and how often: \(news.label)")
        let parcel = page.buttons["tasks.done"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(parcel, in: app), "what was done today is not at the end")
        XCTAssertTrue(parcel.label.contains("查快递到哪了") && parcel.label.contains("明天上午送到"), "what was done does not say how it ended: \(parcel.label)")
        XCTAssertFalse(parcel.label.contains("能撤回"), "something that changed nothing offers to be undone: \(parcel.label)")
    }

    func testAReminderWithoutANameShowsItsWordsInsteadOfBeingCutByCounting() {
        let app = DemoApp.launch("next-31-tasks-many")
        let coat = app.collectionViews.firstMatch.buttons["timer-slot-day-coat"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(coat, in: app), "the reminder without a name is not listed")
        XCTAssertTrue(coat.label.contains("顺便问一下那条围巾上的咖啡印能不能一起洗掉"), "the words of the reminder were cut before the system laid them out: \(coat.label)")
        XCTAssertTrue(coat.label.contains("提醒你"), "the reminder does not say who acts: \(coat.label)")
        let weather = app.collectionViews.firstMatch.buttons["timer-slot-day-weather"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(weather, in: app), "tomorrow is not listed")
        XCTAssertTrue(weather.label.contains("Himawari 去办") && weather.label.contains("每天"), "the work does not say who acts and how often: \(weather.label)")
    }

    func testWithNothingGoingTheTasksPageSaysSoAndTheButtonShowsNoNumber() {
        let app = DemoApp.launch("next-31-chat-empty")
        openTasks(in: app, saying: "tasks.door")
        let page = app.collectionViews.containing(.button, identifier: "tasks.past").firstMatch
        XCTAssertTrue(app.staticTexts["现在没有事"].firstMatch.waitForExistence(timeout: 10), "the tasks page does not say there is nothing")
        for absent in ["等你点头", "正在做", "接下来", "今天办完的"] {
            XCTAssertFalse(page.staticTexts[absent].exists, "\(absent) is an empty group")
        }
        XCTAssertFalse(page.buttons["tasks.ahead"].exists, "a door opens onto nothing")
        page.buttons["tasks.past"].tap()
        XCTAssertTrue(app.navigationBars["以前的"].waitForExistence(timeout: 5), "what was done before cannot be reached on a quiet day")
    }

    func testTheFiveKindsOfDayInLightDarkAndTheLargestText() {
        let days: [(name: String, spoken: String, number: Int, red: Bool)] = [
            ("busy", "tasks.door.working", 2, false),
            ("waiting", "tasks.door.waiting", 2, true),
            ("quiet", "tasks.door", 0, false),
            ("many", "tasks.door", 0, false),
            ("empty", "tasks.door", 0, false),
        ]
        let looks: [(name: String, appearance: String, textSize: String?)] = [("light", "light", nil), ("dark", "dark", nil), ("largest", "light", DemoApp.largestText)]
        for day in days {
            for look in looks {
                let app = DemoApp.launch("next-31-chat-\(day.name)", appearance: look.appearance, textSize: look.textSize)
                let button = tasksButton(in: app)
                XCTAssertTrue(button.waitForExistence(timeout: 10), "\(day.name): the chat has no tasks button")
                XCTAssertEqual(button.label, count(day.spoken, day.number), "\(day.name): the tasks button says something else")
                XCTAssertEqual(hasRedNumber(on: button, in: app), day.red, "\(day.name) \(look.name): red belongs only to what waits for the owner")
                attachScreenshot("chat-\(day.name)-\(look.name)", app: app)
                button.tap()
                XCTAssertTrue(app.navigationBars[SourceText.zh(module, "tasks.door")].waitForExistence(timeout: 5), "\(day.name): the tasks button opens nothing")
                Thread.sleep(forTimeInterval: 1)
                attachScreenshot("tasks-\(day.name)-\(look.name)", app: app)
                if day.name == "busy", look.textSize == nil {
                    XCTAssertEqual(app.buttons.matching(identifier: "background.job.stop").count, 2, "something under way cannot be stopped where it is shown")
                    app.swipeUp()
                    XCTAssertTrue(app.buttons["tasks.done"].firstMatch.waitForExistence(timeout: 5), "what was done today is not listed")
                    let changed = app.buttons.matching(identifier: "tasks.done").matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "改好周五的会议时间", "能撤回")).firstMatch
                    XCTAssertTrue(changed.exists, "a change made today does not say what was changed")
                    attachScreenshot("tasks-\(day.name)-\(look.name)-end", app: app)
                }
                app.terminate()
            }
        }
    }

    private func openTasks(in app: XCUIApplication, saying key: String? = nil) {
        let button = tasksButton(in: app)
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the chat has no tasks button")
        if let key { XCTAssertEqual(button.label, SourceText.zh(module, key), "the button counts something") }
        button.tap()
        XCTAssertTrue(app.navigationBars[SourceText.zh(module, "tasks.door")].waitForExistence(timeout: 5), "one tap on the tasks button does not open the tasks page")
    }

    private func hasRedNumber(on button: XCUIElement, in app: XCUIApplication) -> Bool {
        let window = app.windows.firstMatch
        guard let image = window.screenshot().image.cgImage else { return false }
        let corner = CGRect(x: button.frame.midX, y: button.frame.minY - 6, width: button.frame.width / 2 + 6, height: button.frame.height / 2)
        return InkSample.redShare(of: image, in: window.frame, area: corner) > 0.05
    }

    private func assertBetweenTheQuestions(_ line: XCUIElement, in app: XCUIApplication) {
        let old = labelled(oldQuestion, in: app).frame
        let new = labelled(newQuestion, in: app).frame
        let answer = labelled(newAnswer, in: app).frame
        XCTAssertGreaterThan(line.frame.minY, old.minY, "the line is above its own question")
        XCTAssertLessThan(line.frame.maxY, new.minY, "the line of the earlier job sits under the newer question")
        XCTAssertLessThan(new.minY, answer.minY, "the answer is above its question")
    }

    private func tasksButton(in app: XCUIApplication) -> XCUIElement {
        app.buttons["chat.tasks"].firstMatch
    }

    private func count(_ key: String, _ number: Int) -> String {
        SourceText.zh(module, key).replacingOccurrences(of: "%d", with: String(number))
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
