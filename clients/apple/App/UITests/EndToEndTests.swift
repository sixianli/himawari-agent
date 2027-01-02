import Foundation
import XCTest

@MainActor
final class EndToEndTests: XCTestCase {
    private var backend: EndToEndBackend!
    private var answers: EndToEndBackend.Answers!
    private var app: XCUIApplication!
    private var origin: String!

    override func setUp() async throws {
        continueAfterFailure = false
        backend = try EndToEndBackend.fromEnvironment()
        answers = try await backend.answers()
        try await backend.goOnline()
        addUIInterruptionMonitor(withDescription: "system permission alert") { alert in
            guard let allow = alert.buttons.allElementsBoundByIndex.last else { return false }
            allow.tap()
            return true
        }
        origin = try await backend.serverOrigin()
        app = XCUIApplication.himawari(passkeyOrigin: origin)
        app.launch()
        try await app.signInIfNeeded(backend: backend, origin: origin)
        SystemAlerts.allow(within: Self.systemAlertsSeen ? 1 : 5)
        Self.systemAlertsSeen = true
        app.discardUnsentMessage()
        XCTAssertFalse(app.sendButton.exists, "a message an earlier test never sent is still in the input box, so this test cannot start from an empty one")
    }

    private static var systemAlertsSeen = false
    private var stopsAnswerOnTearDown = false

    override func tearDown() async throws {
        if let app, app.state != .notRunning {
            attachScreenshot("\(name) end", app: app)
            if stopsAnswerOnTearDown, stopButton().exists { stopButton().tap() }
        }
        try? await backend?.goOnline()
    }

    func testSendingShowsTheAnswerWhileItIsStillArriving() async throws {
        let text = "stream \(UUID().uuidString.prefix(6))"
        send(text)
        let opening = "\(answers.opening)“\(text)”"
        var finished = false
        var firstShown: Date?
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            let answer = app.texts(containing: opening).firstMatch
            if answer.exists {
                firstShown = firstShown ?? Date()
                let shown = [answer.label, answer.value as? String ?? ""].joined()
                if shown.contains(answers.ending) {
                    finished = true
                    break
                }
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertTrue(finished, "the answer to \"\(text)\" never finished on screen")
        let steps = app.shownSteps(containing: opening)
        XCTAssertGreaterThan(steps.count, 1, "the app recorded \(steps.count) text updates for the answer: it was not shown while it was streaming")
        XCTAssertLessThan(steps.first?.length ?? 0, steps.last?.length ?? 0, "the answer was already complete the first time the app showed it")
        let gaps = zip(steps, steps.dropFirst()).map { $1.at.timeIntervalSince($0.at) }.sorted()
        if let longest = gaps.last {
            print("E2E_OUTPUT_INTERVAL_MS max=\(Int(longest * 1000)) median=\(Int(gaps[gaps.count / 2] * 1000)) updates=\(steps.count)")
        }
        let modelAt = try await backend.firstCharacterArrival(of: opening)
        let shownAt = try XCTUnwrap(app.firstShown(startingWith: opening), "the app did not record when it first showed the start of \"\(opening)\"")
        let latency = shownAt.timeIntervalSince(modelAt)
        print("E2E_FIRST_TEXT_LATENCY_MS \(Int(latency * 1000)) probed=\(Int((firstShown?.timeIntervalSince(modelAt) ?? 0) * 1000))")
        reportNetworkTiming(steps: steps, from: modelAt)
        XCTAssertLessThan(latency, Self.firstTextLatencyLimit, "the phone showed the first text of \"\(opening)\" \(Int(latency * 1000)) ms after the model wrote its first character")
    }

    static let firstTextLatencyLimit: TimeInterval = 3

    private func reportNetworkTiming(steps: [(at: Date, length: Int)], from modelAt: Date) {
        guard let last = steps.last?.at else { return }
        let arrivals = app.networkArrivals().filter {
            $0.at >= modelAt.addingTimeInterval(-1) && $0.at <= last.addingTimeInterval(1)
        }
        guard arrivals.count > 1 else {
            print("E2E_NETWORK_INTERVAL_MS none arrivals=\(arrivals.count)")
            return
        }
        let gaps = zip(arrivals, arrivals.dropFirst()).map { $1.at.timeIntervalSince($0.at) }.sorted()
        print("E2E_NETWORK_INTERVAL_MS max=\(Int((gaps.last ?? 0) * 1000)) median=\(Int(gaps[gaps.count / 2] * 1000)) arrivals=\(arrivals.count)")
        let lags = steps.compactMap { step -> TimeInterval? in
            guard let arrival = arrivals.first(where: { $0.end >= step.length }) else { return nil }
            return step.at.timeIntervalSince(arrival.at)
        }.sorted()
        if let worst = lags.last {
            print("E2E_NETWORK_TO_SCREEN_MS max=\(Int(worst * 1000)) median=\(Int(lags[lags.count / 2] * 1000)) matched=\(lags.count)")
        }
    }

    func testALongAnswerNeverCoversTheQuestionAndItsNewestLineStaysInViewFromTheFirstWordToTheEnd() async throws {
        let text = "\(answers.longRequest) grow \(UUID().uuidString.prefix(6))"
        send(text)
        let opening = "\(answers.opening)“\(text)”"
        var covered: [String] = []
        var hidden: [String] = []
        var gone: [String] = []
        var hiddenBefore = false
        var seen = false
        var newest = 0
        var finished = false
        let deadline = Date().addingTimeInterval(120)
        while Date() < deadline {
            let shot = LiveChatShot(app)
            let asked = shot.lowest(saying: text)
            let start = shot.lowest(startingWith: opening)
            let line = shot.newestListLine(below: asked?.minY ?? -.infinity)
            if line != nil || start != nil {
                seen = true
            } else if seen {
                gone.append("第 \(newest) 行之后")
            }
            if let asked, let start, start.minY < asked.maxY - 1 {
                covered.append("回答开头 \(start) 问题 \(asked)")
            }
            if let (number, frame) = line {
                newest = max(newest, number)
                let behind = frame.maxY > shot.input.minY + ChatComposerTests.lineGlidingIn || frame.minY < shot.window.minY
                if behind, hiddenBefore { hidden.append("第 \(number) 行 \(frame) 输入框 \(shot.input.minY)") }
                hiddenBefore = behind
            }
            if finished { break }
            finished = answerFinished(to: text)
            try await Task.sleep(for: .milliseconds(150))
        }
        attachScreenshot("long answer written in place", app: app)
        XCTAssertTrue(finished, "the long answer to \"\(text)\" never finished on screen")
        XCTAssertEqual(newest, answers.longAnswerLines, "the newest line of the long answer seen on screen was \(newest)")
        XCTAssertTrue(covered.isEmpty, "the answer being written was drawn over the question above it: \(covered.prefix(5))")
        XCTAssertTrue(hidden.isEmpty, "the newest line of the answer stayed out of view while it was written: \(hidden.prefix(5))")
        XCTAssertTrue(gone.isEmpty, "the answer left the screen while it was being written or handed over to the finished message: \(gone.prefix(5))")
    }

    func testTappingSendTwiceQuicklySendsTheMessageOnce() async throws {
        let text = "twice \(UUID().uuidString.prefix(6))"
        let composer = focusedComposer()
        composer.typeText(text)
        XCTAssertTrue(app.waitFor(5) { app.sendButton.exists }, "no send button after typing")
        app.sendButton.doubleTap()
        XCTAssertTrue(
            app.waitFor(60) { app.texts(containing: "\(answers.opening)“\(text)”").firstMatch.exists },
            "no answer for \"\(text)\""
        )
        let sent = try await waitForStored(text)
        XCTAssertEqual(sent, 1, "the server stored \"\(text)\" \(sent) times after a double tap on send")
        try await Task.sleep(for: .seconds(2))
        let bubbles = app.staticTexts.matching(NSPredicate(format: "label == %@", text)).count
        XCTAssertEqual(bubbles, 1, "the chat shows \"\(text)\" \(bubbles) times after a double tap on send")
    }

    func testStaysConnectedWhileIdle() async throws {
        let offline = [AppStrings.text("chat.offline"), AppStrings.text("main.connecting"), AppStrings.text("chat.reconnecting"), AppStrings.text("chat.queued.offline")]
        let shownOffline = app.waitFor(20, poll: 0.5) {
            offline.contains { app.texts(containing: $0).firstMatch.exists } || app.composer.placeholderValue == offline[0]
        }
        XCTAssertFalse(shownOffline, "the chat said it was not connected while the server was up and nothing was happening")
    }

    func testAMessageWrittenOfflineIsSentOnceTheServerIsBack() async throws {
        try await backend.goOffline()
        let placeholder = AppStrings.text("chat.offline")
        XCTAssertTrue(
            app.waitFor(30) { app.composer.placeholderValue == placeholder },
            "the chat did not say it was offline after the server went away"
        )
        let text = "offline \(UUID().uuidString.prefix(6))"
        send(text)
        try await backend.goOnline()
        XCTAssertTrue(
            app.waitFor(90) { app.texts(containing: "\(answers.opening)“\(text)”").firstMatch.exists },
            "the message written offline was not answered after the server came back"
        )
        XCTAssertTrue(
            app.waitFor(15) { app.composer.placeholderValue == AppStrings.text("chat.input.placeholder") },
            "the chat still says it is offline after the server came back"
        )
        let sent = try await waitForStored(text)
        XCTAssertEqual(sent, 1, "the server stored the offline message \(sent) times")
    }

    func testTheMainChatOpensByItselfOnceTheServerIsBackFromARestart() async throws {
        XCTAssertTrue(app.waitFor(60) { app.composer.exists }, "the main chat never opened while the server was up")
        app.terminate()
        try await backend.goOffline()
        app.launch()
        let reconnecting = AppStrings.text("chat.reconnecting")
        XCTAssertTrue(
            app.waitFor(5) { app.composer.exists },
            "the main chat from the last launch did not show at once while the server was down"
        )
        XCTAssertFalse(app.texts(containing: AppStrings.text("main.connecting")).firstMatch.exists, "the app waited for the server instead of showing the remembered chat")
        XCTAssertTrue(
            app.waitFor(30) { app.texts(containing: reconnecting).firstMatch.exists },
            "the chat did not say it was reconnecting while the server was down"
        )
        try await backend.goOnline()
        XCTAssertTrue(
            app.waitFor(60) { !app.texts(containing: reconnecting).firstMatch.exists },
            "the chat still says it is reconnecting after the server came back"
        )
        XCTAssertTrue(app.composer.exists, "the main chat went away after the server came back")
    }

    func testLongPressOnAMessageOpensItsMenu() async throws {
        let text = "menu \(UUID().uuidString.prefix(6))"
        send(text)
        XCTAssertTrue(
            app.waitFor(60) { answerFinished(to: text) },
            "no finished answer for \"\(text)\""
        )
        let bubble = app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
        let copy = app.buttons[AppStrings.text("chat.menu.copy")]
        XCTAssertTrue(pressWhenStill(bubble, until: copy), "long press did not open the message menu")
        attachScreenshot("message menu", app: app)
        XCTAssertTrue(app.buttons[AppStrings.text("chat.menu.reply")].exists)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(app.waitFor(5) { !copy.exists }, "the message menu did not close")
    }

    func testLongPressOnAnAnswerThatUsedAToolOpensItsSteps() async throws {
        let text = "\(answers.toolRequest) \(UUID().uuidString.prefix(6))"
        send(text)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "no finished answer for \"\(text)\"")
        let steps = app.buttons[AppStrings.text("chat.menu.steps")]
        XCTAssertTrue(pressWhenStill(answer(to: text), until: steps), "the menu of an answer that used a tool has no steps item")
        attachScreenshot("menu of an answer that used a tool", app: app)
        steps.tap()
        XCTAssertTrue(app.texts(containing: answers.toolActivity).firstMatch.waitForExistence(timeout: 10), "the steps sheet does not show the tool step")
        attachScreenshot("steps of an answer that used a tool", app: app)
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(app.waitFor(5) { !app.texts(containing: answers.toolActivity).firstMatch.exists }, "the steps sheet did not close")

        let plain = "plain \(UUID().uuidString.prefix(6))"
        send(plain)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: plain) }, "no finished answer for \"\(plain)\"")
        let copy = app.buttons[AppStrings.text("chat.menu.copy")]
        XCTAssertTrue(pressWhenStill(answer(to: plain), until: copy), "long press did not open the message menu")
        XCTAssertFalse(app.buttons[AppStrings.text("chat.menu.steps")].exists, "an answer that used no tool offers steps")
        attachScreenshot("menu of an answer that used no tool", app: app)
    }

    func testABrowserStepShowsThePageHimawariSawAndOtherStepsShowNoPicture() async throws {
        let browse = "\(answers.browseRequest) \(UUID().uuidString.prefix(6))"
        send(browse)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: browse) }, "no finished answer for \"\(browse)\"")
        let tool = "\(answers.toolRequest) \(UUID().uuidString.prefix(6))"
        send(tool)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: tool) }, "no finished answer for \"\(tool)\"")
        app.openAllTasks()
        let round = { (words: String) in self.app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        let step = app.buttons.matching(identifier: "tasks.step").firstMatch
        let picture = app.buttons.matching(identifier: "tasks.step.picture").firstMatch

        XCTAssertTrue(round(browse).waitForExistence(timeout: 10), "the tasks list has no row for \"\(browse)\"")
        round(browse).tap()
        XCTAssertTrue(app.texts(containing: answers.browseActivity).firstMatch.waitForExistence(timeout: 10), "the round that browsed does not show its step")
        XCTAssertTrue(step.waitForExistence(timeout: 10), "the browser step cannot be opened")
        step.tap()
        XCTAssertTrue(picture.waitForExistence(timeout: 10), "the opened browser step does not show the page Himawari saw")
        attachScreenshot("a browser step with its picture", app: app)
        picture.tap()
        let done = app.buttons[AppStrings.text("common.ok")].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10), "tapping the picture did not open it large")
        attachScreenshot("the picture opened large", app: app)
        done.tap()
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(step.waitForExistence(timeout: 10), "going back from a step did not return to the round")
        app.navigationBars.buttons.firstMatch.tap()

        XCTAssertTrue(round(tool).waitForExistence(timeout: 10), "going back did not return to the tasks list")
        round(tool).tap()
        XCTAssertTrue(step.waitForExistence(timeout: 10), "the step of the round that used a tool cannot be opened")
        step.tap()
        let record = app.buttons.matching(identifier: "tasks.step.record").firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 10), "the opened step offers no full record")
        XCTAssertFalse(picture.exists, "a step that took no picture shows one")
        XCTAssertFalse(app.texts(containing: AppStrings.text("tasks.step.picture")).firstMatch.exists, "a step that took no picture has a picture section")
        attachScreenshot("a step without a picture", app: app)
        record.tap()
        XCTAssertTrue(app.texts(containing: AppStrings.text("tasks.step.output")).firstMatch.waitForExistence(timeout: 10), "the opened step does not show what came back")
    }

    func testTheTasksListOnTheHimawariPageOpensEachRoundWithItsSteps() async throws {
        let tool = "\(answers.toolRequest) \(UUID().uuidString.prefix(6))"
        send(tool)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: tool) }, "no finished answer for \"\(tool)\"")
        let plain = "plain \(UUID().uuidString.prefix(6))"
        send(plain)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: plain) }, "no finished answer for \"\(plain)\"")
        app.openAllTasks()
        let round = { (words: String) in self.app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        XCTAssertTrue(round(tool).waitForExistence(timeout: 10), "the tasks list has no row for \"\(tool)\"")
        XCTAssertTrue(round(plain).exists, "the tasks list has no row for \"\(plain)\"")
        let plainTop = try round(plain).snapshot().frame.minY
        let toolTop = try round(tool).snapshot().frame.minY
        XCTAssertLessThan(plainTop, toolTop, "the newest round is not on top")
        attachScreenshot("tasks list", app: app)

        round(tool).tap()
        XCTAssertTrue(app.texts(containing: answers.toolActivity).firstMatch.waitForExistence(timeout: 10), "the round that used a tool does not show its step")
        attachScreenshot("a round that used a tool", app: app)
        let step = app.buttons.matching(identifier: "tasks.step").firstMatch
        XCTAssertTrue(step.waitForExistence(timeout: 10), "the step of the round that used a tool cannot be opened")
        step.tap()
        let record = app.buttons.matching(identifier: "tasks.step.record").firstMatch
        XCTAssertTrue(record.waitForExistence(timeout: 10), "the opened step offers no full record")
        XCTAssertFalse(app.texts(containing: AppStrings.text("tasks.step.input")).firstMatch.exists, "the opened step shows what the tool was given before the full record is opened")
        attachScreenshot("one step opened", app: app)
        record.tap()
        XCTAssertTrue(app.texts(containing: AppStrings.text("tasks.step.output")).firstMatch.waitForExistence(timeout: 10), "the opened step does not show what came back")
        XCTAssertTrue(app.texts(containing: AppStrings.text("tasks.step.input")).firstMatch.waitForExistence(timeout: 5), "the opened step does not show what the tool was given")
        attachScreenshot("the full record of a step", app: app)
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(record.waitForExistence(timeout: 10), "going back from the full record did not return to the step")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(step.waitForExistence(timeout: 10), "going back from a step did not return to the round")
        app.navigationBars.buttons.firstMatch.tap()

        XCTAssertTrue(round(plain).waitForExistence(timeout: 10), "going back did not return to the tasks list")
        round(plain).tap()
        XCTAssertTrue(app.texts(containing: AppStrings.text("tasks.round.noSteps")).firstMatch.waitForExistence(timeout: 10), "the round that used no tool does not say so")
        XCTAssertFalse(app.texts(containing: answers.toolActivity).firstMatch.exists, "the round that used no tool shows a tool step")
        XCTAssertFalse(app.buttons.matching(identifier: "tasks.step").firstMatch.exists, "the round that used no tool has a step to open")
        attachScreenshot("a round that used no tool", app: app)
    }

    func testARoundThatSplitOffASubtaskShowsItUnderItsStepAndOpensItsOwnPage() async throws {
        let split = "\(answers.splitRequest) \(UUID().uuidString.prefix(6))"
        send(split)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: split) }, "no finished answer for \"\(split)\"")
        let plain = "plain \(UUID().uuidString.prefix(6))"
        send(plain)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: plain) }, "no finished answer for \"\(plain)\"")
        app.openAllTasks()
        let round = { (words: String) in self.app.buttons.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        XCTAssertTrue(round(split).waitForExistence(timeout: 10), "the tasks list has no row for \"\(split)\"")
        let splitLabel = String(format: AppStrings.text("tasks.round.split"), 1)
        XCTAssertTrue(app.waitFor(10) { round(split).label.contains(splitLabel) }, "the round that split off a subtask does not say how many")
        XCTAssertFalse(round(plain).label.contains(String(format: AppStrings.text("tasks.round.split"), 0)), "the plain round says it split")
        attachScreenshot("tasks list with a split round", app: app)

        round(split).tap()
        let step = app.buttons.matching(identifier: "tasks.step").firstMatch
        XCTAssertTrue(app.texts(containing: answers.splitActivity).firstMatch.waitForExistence(timeout: 10), "the round does not show the step that opened the subtask")
        let subtask = app.buttons.matching(identifier: "tasks.subthread").firstMatch
        XCTAssertTrue(subtask.waitForExistence(timeout: 10), "the subtask is not listed in its round")
        XCTAssertTrue(subtask.label.contains(answers.splitTitle), "the subtask row does not show its title")
        XCTAssertLessThan(try step.snapshot().frame.minY, try subtask.snapshot().frame.minY, "the subtask is not under the step that opened it")
        XCTAssertFalse(app.texts(containing: AppStrings.text("tasks.round.treeUnreadable")).firstMatch.exists, "the round says its subtasks cannot be read")
        attachScreenshot("a round with its subtask under the step", app: app)

        subtask.tap()
        let crumbs = app.staticTexts.matching(identifier: "subthread.crumbs").firstMatch
        XCTAssertTrue(crumbs.waitForExistence(timeout: 10), "the subtask page does not say where it is in the tree")
        XCTAssertEqual(crumbs.label, "\(AppStrings.text("tasks.crumb.main")) › \(answers.splitTitle)")
        attachScreenshot("the subtask page", app: app)
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()

        XCTAssertTrue(round(plain).waitForExistence(timeout: 10), "going back did not return to the tasks list")
        round(plain).tap()
        XCTAssertTrue(app.texts(containing: AppStrings.text("tasks.round.noSteps")).firstMatch.waitForExistence(timeout: 10), "the plain round does not say it used no tool")
        XCTAssertFalse(app.buttons.matching(identifier: "tasks.subthread").firstMatch.exists, "the plain round lists a subtask")
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "tasks.round.followUp").firstMatch.exists, "the plain round has a section for a returned result")
        XCTAssertFalse(app.texts(containing: AppStrings.text("tasks.round.treeUnreadable")).firstMatch.exists, "the plain round says its subtasks cannot be read")
    }

    func testALongConversationScrollsToItsStartAndBack() async throws {
        let first = "scroll start \(UUID().uuidString.prefix(6))"
        send(first)
        XCTAssertTrue(app.waitFor(60) { app.texts(containing: "\(answers.opening)“\(first)”").firstMatch.exists })
        let long = "\(answers.longRequest) \(UUID().uuidString.prefix(6))"
        send(long)
        XCTAssertTrue(app.waitFor(120) { answerFinished(to: long) }, "the long answer did not finish")
        let start = app.staticTexts.matching(NSPredicate(format: "label == %@", first)).firstMatch
        dismissKeyboard()
        let window = (try? app.windows.firstMatch.snapshot().frame) ?? .zero
        let reachedStart = app.waitFor(120, poll: 0.1) {
            guard let frame = try? start.snapshot().frame, !frame.isEmpty else {
                app.swipeDown()
                return false
            }
            if frame.minY >= window.minY, frame.maxY <= window.maxY { return true }
            if frame.minY > window.midY { app.swipeUp() } else { app.swipeDown() }
            return false
        }
        XCTAssertTrue(reachedStart, "could not scroll back to the start of the conversation")
        XCTAssertTrue(app.composer.isHittable, "the input box is not usable after scrolling")
    }

    func testVeryLongConversationSendingKeepsTheMessagesOnScreen() async throws {
        let total = try await backend.seedMainThread(messages: 400)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open after the long conversation was loaded")
        let lastSeeded = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "seed \(total)")).firstMatch
        XCTAssertTrue(app.waitFor(60) { app.shows(lastSeeded) }, "the newest old message is not on screen after opening a \(total)-message conversation")
        let text = "long \(UUID().uuidString.prefix(6))"
        send(text)
        let sent = app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
        var blankFor = 0
        let deadline = Date().addingTimeInterval(60)
        var finished = false
        while Date() < deadline {
            let answer = app.texts(containing: "\(answers.opening)“\(text)”").firstMatch
            if answer.exists, [answer.label, answer.value as? String ?? ""].joined().contains(answers.ending) {
                finished = true
                break
            }
            if app.shows(sent) || app.shows(lastSeeded) { blankFor = 0 } else { blankFor += 1 }
            XCTAssertLessThan(blankFor, 20, "the chat area went blank while sending in a \(total)-message conversation")
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertTrue(finished, "the answer in the long conversation never finished on screen")
        XCTAssertTrue(app.shows(sent) || app.texts(containing: "\(answers.opening)“\(text)”").firstMatch.exists, "nothing of the new exchange is on screen")
    }

    func testTappingASystemNotificationLeadsToTheLineInTheChatThatSaysTheSame() async throws {
        let question = "notice \(UUID().uuidString.prefix(6))"
        send(question)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: question) }, "no finished answer for \"\(question)\"")
        let notice = try await backend.systemNotice()
        let total = try await backend.seedMainThread(messages: 60)
        app.terminate()
        app.launchEnvironment["HIMAWARI_E2E_LOCAL_NOTIFICATION"] = notice.push
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["允许", "Allow"])).firstMatch
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open")
        let newest = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "seed \(total)")).firstMatch
        XCTAssertTrue(app.waitFor(60) { app.shows(newest) }, "the newest message is not on screen after opening")
        let line = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", notice.body)).firstMatch
        XCTAssertFalse(app.shows(line), "the notice is on screen before its notification was tapped, so this test proves nothing")
        let tasks = app.buttons["chat.tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 10), "the chat has no tasks button")
        tasks.tap()
        let page = app.collectionViews.buttons["tasks.past"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "the tasks page did not open")

        let banner = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "e2e-notification-tap")).firstMatch
        XCTAssertTrue(app.waitFor(30) { banner.exists }, "the notification banner never appeared")
        banner.tap()

        XCTAssertTrue(app.waitFor(20) { app.shows(line) }, "tapping the notification did not bring up the line it is about")
        XCTAssertFalse(page.exists, "the tasks page still covers the chat")
        attachScreenshot("the line the notification is about", app: app)
    }

    func testANoticeThatIsOverChangesInPlaceInsteadOfAddingAnother() async throws {
        let outage = try await backend.serverOutage()
        app.terminate()
        app.launchEnvironment["HIMAWARI_E2E_NOTICE_CHANGES"] = outage.changes
        app.launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["允许", "Allow"])).firstMatch
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open")
        let tasks = app.buttons["chat.tasks"].firstMatch
        XCTAssertTrue(tasks.waitForExistence(timeout: 10), "the chat has no tasks button")
        tasks.tap()

        func entries(_ title: String) -> XCUIElementQuery {
            springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title))
        }
        XCTAssertTrue(app.waitFor(30) { entries(outage.downTitle).firstMatch.exists }, "the notice that the server is down never appeared")
        XCTAssertTrue(app.waitFor(30) { !entries(outage.downTitle).firstMatch.exists }, "the banner never went away by itself")
        XCTAssertTrue(openNotificationList(springboard) { entries(outage.downTitle).firstMatch.exists }, "the notice is not in the list")
        try await Task.sleep(for: .seconds(2))
        let whileDown = entries(outage.downTitle).count
        attachScreenshot("the server is down", app: springboard)

        XCTAssertTrue(app.waitFor(120) { entries(outage.upTitle).firstMatch.exists }, "the notice never said the server is back")
        try await Task.sleep(for: .seconds(2))
        attachScreenshot("the same notice once the server is back", app: springboard)
        XCTAssertEqual(entries(outage.downTitle).count, 0, "the old notice still says the server is down")
        XCTAssertEqual(entries(outage.upTitle).count, whileDown, "the recovery is not the same one entry")
    }

    private func openNotificationList(_ springboard: XCUIApplication, isOpen: () -> Bool) -> Bool {
        for _ in 0..<3 {
            springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0)).press(
                forDuration: 0.1,
                thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.9))
            )
            if app.waitFor(5, isOpen) { return true }
        }
        return false
    }

    func testVeryLongConversationJumpingToTheLatestAnswersQuickly() async throws {
        let total = try await backend.seedMainThread(messages: 400)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open after the long conversation was loaded")
        let lastSeeded = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "seed \(total)")).firstMatch
        XCTAssertTrue(app.waitFor(60) { app.shows(lastSeeded) }, "the newest old message is not on screen after opening a \(total)-message conversation")
        for _ in 0..<40 { app.swipeDown(velocity: .fast) }
        let jump = app.buttons["chat.jumpLatest"].firstMatch
        XCTAssertTrue(app.waitFor(30) { jump.isHittable }, "scrolling up the long chat did not bring up the jump-to-latest button")
        let started = Date()
        jump.tap()
        XCTAssertTrue(app.waitFor(30) { app.shows(lastSeeded) }, "the newest message did not come back within 30 seconds after jumping to the latest")
        XCTAssertLessThan(Date().timeIntervalSince(started), 30)
    }

    func testANinetyMessageConversationKeepsItsHistoryOnScreenWhileAnswering() async throws {
        let total = try await backend.seedMainThread(messages: 90)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open after 90 messages were added")
        let lastSeeded = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "seed \(total)")).firstMatch
        XCTAssertTrue(app.waitFor(60) { app.shows(lastSeeded) }, "the newest old message is not on screen after opening a \(total)-message conversation")
        let text = "history \(UUID().uuidString.prefix(6))"
        send(text)
        let sent = app.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
        var vanishedFor = 0
        var longestVanish = 0
        let deadline = Date().addingTimeInterval(90)
        while Date() < deadline, !answerFinished(to: text) {
            vanishedFor = !app.shows(lastSeeded) && !app.shows(sent) ? vanishedFor + 1 : 0
            longestVanish = max(longestVanish, vanishedFor)
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTAssertTrue(answerFinished(to: text), "the answer to \"\(text)\" never finished")
        XCTAssertLessThan(longestVanish, 3, "the earlier messages and the new one were both off screen for \(longestVanish * 200) ms while the new message was answered, longer than the new message takes to rise into place")
    }

    func testEveryRowOnTheHimawariPageOpensAndSwipesBack() async throws {
        let himawariPage = AppStrings.text("chat.herPage")
        app.buttons[himawariPage].firstMatch.tap()
        let title = app.navigationBars[himawariPage]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the Himawari page did not open")
        try await Task.sleep(for: .seconds(2))
        let list = app.himawariPageList
        XCTAssertTrue(list.waitForExistence(timeout: 10), "the Himawari page has no list")
        let rows = list.buttons.allElementsBoundByIndex
            .filter { $0.isHittable }
            .map(\.label)
        XCTAssertFalse(rows.isEmpty, "the Himawari page has no rows")
        for row in rows {
            let button = list.buttons[row].firstMatch
            guard button.exists else { continue }
            button.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
            let pushed = app.waitFor(5) { !title.exists || !title.isHittable }
            XCTAssertTrue(pushed, "tapping the right side of \"\(row)\" on the Himawari page did nothing")
            guard pushed else { continue }
            attachScreenshot("the Himawari page / \(row)", app: app)
            let back = { title.exists && title.isHittable }
            if title.exists {
                let close = app.buttons[AppStrings.manage("close")].firstMatch
                if close.exists {
                    close.tap()
                } else {
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12))
                        .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95)))
                }
                XCTAssertTrue(app.waitFor(5, back), "closing \"\(row)\" did not return to the Himawari page")
                continue
            }
            var returned = false
            for _ in 0..<2 where !returned {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).press(
                    forDuration: 0.05,
                    thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)),
                    withVelocity: .fast,
                    thenHoldForDuration: 0
                )
                returned = app.waitFor(5, back)
            }
            if !returned { attachScreenshot("the Himawari page / \(row) after swiping back", app: app) }
            XCTAssertTrue(returned, "swiping back from \"\(row)\" did not return to the Himawari page")
        }
    }

    func testChoosingALookReachesTheServerAndStaysAfterTheAppStartsAgain() async throws {
        let himawariPage = AppStrings.text("chat.herPage")
        app.buttons[himawariPage].firstMatch.tap()
        let portrait = app.buttons["her.look"].firstMatch
        XCTAssertTrue(portrait.waitForExistence(timeout: 20), "the portrait on the Himawari page has no way to change the look")
        attachScreenshot("the Himawari page before changing the look", app: app)
        portrait.tap()
        let cat = app.buttons["look.cat"].firstMatch
        let sunflower = app.buttons["look.sunflower"].firstMatch
        XCTAssertTrue(app.waitFor(10) { sunflower.exists && cat.exists && cat.isHittable }, "the sheet does not list the looks the server has")
        XCTAssertTrue(sunflower.isSelected, "the look in use is not marked")
        XCTAssertFalse(cat.isSelected, "a look nobody chose is marked")
        attachScreenshot("the looks to choose from", app: app)
        cat.tap()
        XCTAssertTrue(app.waitFor(10) { cat.isSelected && !sunflower.isSelected }, "tapping the cat did not choose it")
        var saved: String?
        for _ in 0..<20 where saved != "cat" {
            saved = try await backend.chosenLook()
            if saved != "cat" { try await Task.sleep(for: .milliseconds(500)) }
        }
        XCTAssertEqual(saved, "cat", "the server did not keep the look that was tapped")
        attachScreenshot("the looks after choosing the cat", app: app)
        app.terminate()
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open after starting again")
        try await Task.sleep(for: .seconds(2))
        XCTAssertFalse(app.buttons["look.first.done"].exists, "the first look page came back after a look was chosen")
        attachScreenshot("the chat with the cat after starting again", app: app)
        app.buttons[himawariPage].firstMatch.tap()
        XCTAssertTrue(portrait.waitForExistence(timeout: 20), "the portrait is gone after starting again")
        try await Task.sleep(for: .seconds(1))
        attachScreenshot("the Himawari page with the cat", app: app)
        portrait.tap()
        XCTAssertTrue(app.waitFor(10) { cat.exists && cat.isSelected }, "the look was forgotten when the app started again")
        sunflower.tap()
        XCTAssertTrue(app.waitFor(10) { sunflower.isSelected }, "tapping the sunflower did not bring it back")
        for _ in 0..<20 where saved != "sunflower" {
            saved = try await backend.chosenLook()
            if saved != "sunflower" { try await Task.sleep(for: .milliseconds(500)) }
        }
        XCTAssertEqual(saved, "sunflower", "the server did not go back to the sunflower")
    }

    func testThePersonalizationPageShowsTheNameJustChangedOnAnotherDeviceAndItsMemorySearchTakesTyping() async throws {
        let first = "A\(UUID().uuidString.prefix(6))"
        let second = "B\(UUID().uuidString.prefix(6))"
        try await backend.renameOwnerOnAnotherDevice(to: first)
        let himawariPage = AppStrings.text("chat.herPage")
        app.buttons[himawariPage].firstMatch.tap()
        XCTAssertTrue(app.navigationBars[himawariPage].waitForExistence(timeout: 10))
        let settings = app.himawariPageList.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("settingsTitle"))
        ).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "the Himawari page has no settings row")
        settings.tap()
        let personalization = app.collectionViews.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("personalizationTitle"))
        ).firstMatch
        XCTAssertTrue(personalization.waitForExistence(timeout: 10), "the settings page has no personalization row")
        personalization.tap()
        let name = app.collectionViews.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("nameRow"))
        ).firstMatch
        XCTAssertTrue(app.waitFor(10) { name.exists && name.label.contains(first) }, "the personalization page does not show the saved name")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10), "the app did not leave the screen")
        try await backend.renameOwnerOnAnotherDevice(to: second)
        app.activate()
        XCTAssertTrue(
            app.waitFor(15) { name.exists && name.label.contains(second) },
            "after coming back, the open page still shows \"\(name.exists ? name.label : "no name row")\" instead of the name saved on another device"
        )
        for left in [AppStrings.manage("personalizationTitle"), AppStrings.manage("settingsTitle")] {
            let bar = app.navigationBars[left]
            XCTAssertTrue(bar.waitForExistence(timeout: 10), "the page \"\(left)\" is not open")
            bar.buttons.firstMatch.tap()
        }
        let memory = app.himawariPageList.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("memoryTitle"))
        ).firstMatch
        XCTAssertTrue(memory.waitForExistence(timeout: 10), "the Himawari page has no memory row")
        memory.tap()
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 10), "the memory page has no search field")
        search.tap()
        search.typeText("e2e")
        XCTAssertTrue(
            app.waitFor(5) { (search.value as? String)?.contains("e2e") == true },
            "the memory search field did not take typing"
        )
    }

    func testTheMemoryPageStaysAsLongWithTwoHundredMemoriesAndEveryRowStillLeadsSomewhere() async throws {
        let few = 5, some = 56, many = 200
        openHimawariPage()
        openMemoryPage()
        let remembering = app.switches[AppStrings.manage("rememberNew")].firstMatch
        XCTAssertTrue(remembering.waitForExistence(timeout: 10), "the memory page has no switch when nothing is remembered")
        XCTAssertTrue(app.staticTexts[AppStrings.manage("nothingRemembered")].exists, "an empty memory page does not say it is empty")
        XCTAssertFalse(app.buttons["memory.trash"].exists, "an empty trash has a row")
        attachScreenshot("memory page with nothing remembered", app: app)

        let first = try await reopenMemoryPage(remembering: few)
        XCTAssertEqual(first.count, few, "five memories of five topics are not five rows")
        attachScreenshot("memory page with a few memories", app: app)
        topicRow("health").tap()
        let health = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "第 4 条")).firstMatch
        XCTAssertTrue(health.waitForExistence(timeout: 10), "the topic does not list its memory")
        health.tap()
        XCTAssertTrue(app.descendants(matching: .any)["memory-detail-text"].firstMatch.waitForExistence(timeout: 10), "the memory did not open")
        let delete = app.buttons[AppStrings.manage("delete")].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "the memory has no delete button")
        delete.tap()
        XCTAssertTrue(app.staticTexts[AppStrings.manage("topicEmpty")].waitForExistence(timeout: 15), "the topic does not say it is empty once its only memory is gone")
        app.navigationBars.buttons.firstMatch.tap()
        let trash = app.buttons["memory.trash"].firstMatch
        XCTAssertTrue(trash.waitForExistence(timeout: 10), "the deleted memory did not reach the trash")
        XCTAssertFalse(topicRow("health").exists, "a topic without memories still has a row")

        let withSome = try await reopenMemoryPage(remembering: some)
        attachScreenshot("memory page with 56 memories", app: app)
        let withMany = try await reopenMemoryPage(remembering: many)
        attachScreenshot("memory page with 200 memories", app: app)
        XCTAssertEqual(withSome.count, 10, "not every topic that holds a memory has a row")
        XCTAssertEqual(withSome, withMany, "the first page moves as memories are added")

        XCTAssertTrue(app.waitFor(10) { trash.exists || { app.swipeUp(); return trash.exists }() }, "the trash cannot be reached under ten topics")
        trash.tap()
        XCTAssertTrue(app.navigationBars[AppStrings.manage("trashTitle")].waitForExistence(timeout: 10), "the trash did not open")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.waitFor(10) { remembering.exists || { app.swipeDown(); return remembering.exists }() }, "the switch is gone after coming back")
        setRemembering(remembering, to: "0")
        attachScreenshot("memory page with remembering off", app: app)
        _ = try await reopenMemoryPage(remembering: many)
        XCTAssertEqual(remembering.value as? String, "0", "the server did not keep the switch off")
        setRemembering(remembering, to: "1")
    }

    private func setRemembering(_ remembering: XCUIElement, to wanted: String) {
        XCTAssertTrue(DemoApp.flip(remembering, to: wanted, patience: 10), "tapping the switch did not turn it to \(wanted)")
    }

    private func topicRow(_ category: String) -> XCUIElement {
        app.buttons["memory.topic.\(category)"].firstMatch
    }

    private func reopenMemoryPage(remembering count: Int) async throws -> [CGRect] {
        let kept = try await backend.remember(upTo: count)
        XCTAssertEqual(kept, count, "the server holds another number of memories")
        app.navigationBars[AppStrings.manage("memoryTitle")].buttons.firstMatch.tap()
        openMemoryPage()
        let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "memory.topic."))
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 15), "the memory page lists no topics")
        XCTAssertTrue(app.waitFor(10) { rows.count == min(count, 10) }, "the topics on the page do not match what the server holds")
        return try rows.allElementsBoundByIndex.map { try $0.snapshot().frame }
    }

    private func openHimawariPage() {
        let title = AppStrings.text("chat.herPage")
        app.buttons[title].firstMatch.tap()
        XCTAssertTrue(app.navigationBars[title].waitForExistence(timeout: 10), "the Himawari page did not open")
    }

    private func openMemoryPage() {
        let row = app.himawariPageList.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("memoryTitle"))
        ).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the Himawari page has no memory row")
        row.tap()
        XCTAssertTrue(app.navigationBars[AppStrings.manage("memoryTitle")].waitForExistence(timeout: 10), "the memory page did not open")
    }

    func testAStopButtonShowsWhileAnsweringAndStopsTheAnswer() async throws {
        let text = "\(answers.stopRequest) \(UUID().uuidString.prefix(6))"
        stopsAnswerOnTearDown = true
        send(text)
        let opening = answer(to: text)
        XCTAssertTrue(app.waitFor(60) { opening.exists }, "the answer did not start")
        let stop = stopButton()
        XCTAssertTrue(app.waitFor(5) { stop.exists && stop.isEnabled }, "no stop button while Himawari is answering")
        let shownBeforeStop = shownAnswer(to: text)
        stop.tap()
        XCTAssertTrue(app.waitFor(15) { !stop.exists }, "the stop button stayed after tapping it")
        let watchUntil = Date().addingTimeInterval(8)
        while Date() < watchUntil {
            XCTAssertTrue(
                shownAnswer(to: text).contains("\(answers.opening)“\(text)”"),
                "the part of the answer written before stop disappeared from the chat after tapping stop"
            )
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTAssertFalse(answerFinished(to: text), "the answer kept arriving after tapping stop")
        let stored = try await backend.messages().filter { $0.role == "agent" && $0.text.contains(text) }
        XCTAssertFalse(stored.contains { $0.text.contains(answers.ending) }, "the server finished the answer after stop")
        XCTAssertEqual(stored.map(\.status), ["partial"], "the server did not keep the part of the answer written before stop")
        XCTAssertGreaterThanOrEqual(stored.first?.text.count ?? 0, shownBeforeStop.count / 2, "the server kept less than the phone showed before stop")
        app.terminate()
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open again after relaunching")
        XCTAssertTrue(
            app.waitFor(30) { shownAnswer(to: text).contains("\(answers.opening)“\(text)”") },
            "the part of the answer written before stop is gone after opening the app again"
        )
    }

    func testAgreeingOnTheApprovalCardInTheChatLetsTheWaitingStepFinish() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.approvalRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let agree = app.buttons.matching(NSPredicate(format: "label == %@", AppStrings.text("approval.confirm"))).firstMatch
        XCTAssertTrue(app.waitFor(60) { reveal(agree) }, "no approval card with an agree button in the chat while the step waits for the owner")
        XCTAssertFalse(shownAnswer(to: text).contains(answers.sent), "the answer said the email was sent before the owner agreed")
        attachScreenshot("approval card in the chat", app: app)
        agree.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "the answer did not finish after agreeing on the card")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.sent), "after agreeing the answer does not say the email was sent")
        let approvals = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvals.map(\.status), ["approved"], "the server did not record exactly one approved approval for this step")
    }

    func testDecliningOnTheApprovalCardInTheChatLeavesTheStepUndone() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.approvalRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let decline = app.buttons.matching(NSPredicate(format: "label == %@", AppStrings.text("approval.deny"))).firstMatch
        XCTAssertTrue(app.waitFor(60) { reveal(decline) }, "no approval card with a decline button in the chat while the step waits for the owner")
        decline.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "the answer did not finish after declining on the card")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.notSent), "after declining the answer does not say the email was not sent")
        XCTAssertFalse(shownAnswer(to: text).contains(answers.sent), "after declining the answer still says the email was sent")
        let approvals = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvals.map(\.status), ["denied"], "the server did not record exactly one denied approval for this step")
    }

    func testAllowingOnTheAccessCardDoesTheWaitingThingByItselfAndTheNextTimeThereIsNoCard() async throws {
        forgetWhatTheSystemWasTold(about: .calendar)
        let tag = String(UUID().uuidString.prefix(6))
        sendWithKeyboardAway("\(answers.accessAddRequest) \(tag)")
        XCTAssertTrue(app.waitFor(60) { reveal(accessButton) }, "nothing to tap appeared under the message that needs the calendar")
        attachScreenshot("the card that asks for the calendar", app: app)
        accessButton.tap()
        let allow = SystemAlerts.button(["允许完全访问", "Allow Full Access", "フルアクセスを許可"])
        XCTAssertTrue(allow.waitForExistence(timeout: 20), "the card did not open the system's own window")
        attachScreenshot("the system window the card opened", app: XCUIApplication(bundleIdentifier: "com.apple.springboard"))
        allow.tap()
        XCTAssertTrue(app.waitFor(60) { app.texts(containing: answers.accessAdded).firstMatch.exists }, "after allowing, the waiting event was not added by itself: \(outline(of: app))")
        XCTAssertTrue(app.waitFor(10) { !accessButton.exists && accessLine.exists }, "the answered card did not become one line")
        attachScreenshot("the card after allowing", app: app)

        let read = "\(answers.accessReadRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(read)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: read) }, "no finished answer for \"\(read)\"")
        XCTAssertTrue(shownAnswer(to: read).contains(answers.accessRead), "the calendar was not read although it is allowed")
        XCTAssertTrue(shownAnswer(to: read).contains(tag), "the event added after allowing is not in the calendar")
        XCTAssertFalse(accessButton.exists, "an allowed permission was asked for again")
    }

    func testRefusingInTheSystemWindowIsSaidAndTheNextCardLeadsToTheSettingsAndCarriesOnOnceTurnedOn() async throws {
        executionTimeAllowance = 600
        forgetWhatTheSystemWasTold(about: .calendar)
        let others = cardsAlreadyWaiting()
        sendWithKeyboardAway("\(answers.accessReadRequest) \(UUID().uuidString.prefix(6))")
        XCTAssertTrue(app.waitFor(60) { accessButtons.count > others && reveal(accessButton) }, "nothing to tap appeared under the message that needs the calendar")
        accessButton.tap()
        let refuse = SystemAlerts.button(["不允许", "Don’t Allow", "Don't Allow", "許可しない"])
        XCTAssertTrue(refuse.waitForExistence(timeout: 20), "the card did not open the system's own window")
        refuse.tap()
        XCTAssertTrue(app.waitFor(60) { app.texts(containing: answers.accessNotRead).firstMatch.exists }, "after refusing, the answer does not say it was not done: \(outline(of: app))")
        XCTAssertTrue(app.waitFor(10) { accessButtons.count == others && accessLine.exists }, "the refused card did not become one line: \(outline(of: app))")
        attachScreenshot("the card after refusing", app: app)

        sendWithKeyboardAway("\(answers.accessReadRequest) \(UUID().uuidString.prefix(6))")
        XCTAssertTrue(app.waitFor(60) { accessButtons.count > others && reveal(accessButton) }, "asking again after a refusal brought no card")
        XCTAssertTrue(accessButtonSays("access.openSettings"), "the system no longer asks, so the card has to lead to the settings: \(outline(of: app))")
        attachScreenshot("the card once the system no longer asks", app: app)
        accessButton.tap()
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        XCTAssertTrue(settings.wait(for: .runningForeground, timeout: 20), "the card did not open the settings")
        let calendars = settings.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ OR label BEGINSWITH %@ OR label BEGINSWITH %@", "日历", "Calendar", "カレンダー")).firstMatch
        if !calendars.waitForExistence(timeout: 20) {
            attachScreenshot("where the settings opened the first time", app: settings)
            app.activate()
            XCTAssertTrue(accessButtonSays("access.openSettings"), "the card did not stay after coming back with nothing changed: \(outline(of: app))")
            accessButton.tap()
            XCTAssertTrue(settings.wait(for: .runningForeground, timeout: 20), "the card did not open the settings again")
        }
        if !calendars.waitForExistence(timeout: 20) { followThePathOnTheCard(in: settings) }
        XCTAssertTrue(calendars.waitForExistence(timeout: 20), "the settings page has no calendar row: \(outline(of: settings))")
        attachScreenshot("the app's page in the settings", app: settings)
        calendars.tap()
        let full = settings.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["完全访问", "Full Access", "フルアクセス"])).firstMatch
        XCTAssertTrue(full.waitForExistence(timeout: 20), "the calendar page offers no full access: \(outline(of: settings))")
        full.tap()
        let sure = SystemAlerts.button(["允许完全访问", "Allow Full Access", "フルアクセスを許可"])
        XCTAssertTrue(sure.waitForExistence(timeout: 20), "the settings did not ask whether to really allow it: \(outline(of: settings))")
        sure.tap()
        XCTAssertTrue(sure.waitForNonExistence(timeout: 20), "the settings keep asking whether to really allow it")
        attachScreenshot("full access chosen in the settings", app: settings)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20), "the app did not come back from the settings: app=\(app.state.rawValue) settings=\(settings.state.rawValue)")
        attachScreenshot("right after coming back from the settings", app: XCUIApplication(bundleIdentifier: "com.apple.springboard"))
        let goesOn = app.waitFor(90) { app.texts(containing: answers.accessRead).firstMatch.exists }
        attachScreenshot("the chat after the settings", app: XCUIApplication(bundleIdentifier: "com.apple.springboard"))
        XCTAssertTrue(goesOn, "back from the settings the waiting read was not done by itself: app=\(app.state.rawValue) settings=\(settings.state.rawValue) \(outline(of: app))")
        XCTAssertTrue(app.waitFor(10) { accessButtons.count == others }, "the card stayed after the permission was turned on")
        attachScreenshot("back from the settings", app: app)
    }

    func testChoosingAFolderFromTheCardLooksInItAndClosingThePickerKeepsTheCard() async throws {
        let others = cardsAlreadyWaiting()
        sendWithKeyboardAway("\(answers.accessFolderRequest) \(UUID().uuidString.prefix(6))")
        XCTAssertTrue(app.waitFor(60) { accessButtons.count > others && reveal(accessButton) }, "nothing to tap appeared under the message that needs a folder")
        XCTAssertTrue(accessButtonSays("access.chooseFolder"), "the card does not offer to choose a folder: \(outline(of: app))")
        attachScreenshot("the card that asks for a folder", app: app)
        accessButton.tap()
        let close = app.buttons.matching(NSPredicate(format: "label IN %@", ["取消", "Cancel", "キャンセル"])).firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 30), "the card did not open the system's folder picker")
        attachScreenshot("the system's folder picker", app: app)
        close.tap()
        XCTAssertTrue(app.waitFor(20) { !close.exists && reveal(accessButton) }, "closing the picker took the card away")
        XCTAssertFalse(app.texts(containing: answers.accessLooked).firstMatch.exists, "a folder nobody chose was looked in")

        accessButton.tap()
        openAFolderInThePicker()
        XCTAssertTrue(app.waitFor(60) { app.texts(containing: answers.accessLooked).firstMatch.exists }, "the chosen folder was not looked in by itself")
        XCTAssertTrue(app.waitFor(10) { accessButtons.count == others && accessLine.exists }, "the answered card did not become one line")
        attachScreenshot("the card after choosing a folder", app: app)
    }

    func testWhatHimawariThinksOfItselfNeverBringsUpAnAccessCard() async throws {
        forgetWhatTheSystemWasTold(about: .calendar)
        let others = cardsAlreadyWaiting()
        let known = try await Set(backend.approvals().map(\.id))
        let own = "\(answers.accessReadRequest) \(UUID().uuidString.prefix(6))"
        try await backend.startBackgroundRound(saying: own)
        let deadline = Date().addingTimeInterval(210)
        while try await backend.backgroundRound(saying: own).state == "running", Date() < deadline {
            try await Task.sleep(for: .seconds(1))
        }
        let state = try await backend.backgroundRound(saying: own).state
        XCTAssertEqual(state, "finished")
        let asked = try await backend.approvals().filter { !known.contains($0.id) }
        XCTAssertEqual(asked.map(\.status), [], "something Himawari thought of itself asked for a permission")
        XCTAssertFalse(app.waitFor(5, poll: 1) { accessButtons.count > others }, "something Himawari thought of itself asked for a permission")
        XCTAssertFalse(SystemAlerts.button(["不允许", "Don’t Allow", "Don't Allow", "許可しない"]).exists)
        attachScreenshot("nothing is asked for what Himawari thought of itself", app: app)
    }

    private var accessButtons: XCUIElementQuery { app.buttons.matching(identifier: "access.give") }

    private var accessButton: XCUIElement { accessButtons.element(boundBy: max(accessButtons.count - 1, 0)) }

    private func accessButtonSays(_ key: String) -> Bool {
        let wanted = accessButtons.matching(NSPredicate(format: "label == %@", AppStrings.text(key)))
        return app.waitFor(20) { wanted.count > 0 && reveal(accessButton) }
    }

    private var accessLine: XCUIElement { app.descendants(matching: .any).matching(identifier: "access.line").firstMatch }

    private func cardsAlreadyWaiting() -> Int {
        _ = app.waitFor(5, poll: 1) { accessButtons.count > 0 }
        return accessButtons.count
    }

    private func followThePathOnTheCard(in settings: XCUIApplication) {
        for name in ["Apps", "Himawari"] {
            let row = settings.buttons.matching(NSPredicate(format: "label ==[c] %@ OR label ==[c] %@ OR label ==[c] %@", name, name == "Apps" ? "App" : name, name == "Apps" ? "アプリ" : name)).firstMatch
            for _ in 0 ..< 12 where !(row.exists && row.isHittable) { settings.swipeUp() }
            XCTAssertTrue(row.exists && row.isHittable, "the settings have no row \(name): \(outline(of: settings))")
            row.tap()
        }
    }

    private func openAFolderInThePicker() {
        let open = app.buttons.matching(NSPredicate(format: "label IN %@", ["打开", "Open", "開く"])).firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 30), "the folder picker has no open button: \(outline(of: app))")
        let browse = app.buttons.matching(NSPredicate(format: "label IN %@", ["浏览", "Browse", "ブラウズ"])).firstMatch
        if browse.waitForExistence(timeout: 10) { browse.tap() }
        let phone = app.cells.matching(NSPredicate(format: "identifier CONTAINS 'iPhone' OR label CONTAINS 'iPhone'")).firstMatch
        _ = app.waitFor(20) { phone.exists || open.isEnabled }
        attachScreenshot("the places in the folder picker", app: app)
        if phone.exists, phone.isHittable { phone.tap() }
        if !app.waitFor(10, { open.isEnabled }) { makeAFolderInThePicker() }
        attachScreenshot("a folder ready to be chosen", app: app)
        XCTAssertTrue(app.waitFor(20) { open.isEnabled }, "no folder can be chosen: \(outline(of: app))")
        open.tap()
    }

    private func makeAFolderInThePicker() {
        attachScreenshot("the folder picker before a folder is made", app: app)
        let more = app.buttons.matching(NSPredicate(format: "label IN %@", ["更多", "More", "その他"])).firstMatch
        if more.exists { more.tap() }
        let make = app.buttons.matching(NSPredicate(format: "label IN %@", ["新建文件夹", "New Folder", "新規フォルダ"])).firstMatch
        XCTAssertTrue(make.waitForExistence(timeout: 20), "the folder picker cannot make a folder: \(outline(of: app))")
        make.tap()
        let name = "e2e\(UUID().uuidString.prefix(6))"
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20), "the new folder asks for no name: \(outline(of: app))")
        app.typeText("\(name)\n")
        let made = app.cells.matching(NSPredicate(format: "identifier CONTAINS %@ OR label CONTAINS %@", name, name)).firstMatch
        XCTAssertTrue(made.waitForExistence(timeout: 20), "the new folder is not listed: \(outline(of: app))")
        made.tap()
    }

    private func outline(of app: XCUIApplication) -> String {
        let named = app.debugDescription.split(separator: "\n").filter { line in ["label:", "identifier:", "value:"].contains { line.contains($0) } }
        let rows = named.map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "0x[0-9a-f]+, ", with: "", options: .regularExpression) }
        return String(rows.joined(separator: " ⏎ ").prefix(12000))
    }

    private func forgetWhatTheSystemWasTold(about permission: XCUIProtectedResource) {
        app.terminate()
        app.resetAuthorizationStatus(for: permission)
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the chat did not open again")
    }

    func testTakingOverFromTheHandOverCardLetsTheOwnerDragTheSliderAndHimawariGoesOnAfterGivingItBack() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.handOverRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let takeOver = app.buttons.matching(identifier: "handOver.takeOver").firstMatch
        guard app.waitFor(90, { reveal(takeOver) }) else {
            return XCTFail("no hand-over card in the chat while Himawari waits for the owner")
        }
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "Himawari kept working instead of ending the round with the card left in the chat")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.handOverLeft), "the answer does not say the card is left for the owner")
        XCTAssertTrue(reveal(takeOver), "the hand-over card went away once the round had ended")
        XCTAssertFalse(app.buttons.matching(identifier: "handOver.signIn").firstMatch.exists, "a hand-over in the public browser offers to type a login, which only the owner's browser can take")
        attachScreenshot("hand-over card in the chat", app: app)
        takeOver.tap()
        let driving = app.descendants(matching: .any).matching(identifier: "browser.live.driving").firstMatch
        guard driving.waitForExistence(timeout: 60) else {
            return XCTFail("tapping the card did not open the live browser in the owner's control")
        }
        XCTAssertTrue(app.waitFor(10) { driving.label.contains(AppStrings.text("browser.live.driving")) }, "the owner is in control, but the picture says: \(driving.label)")
        let page = app.descendants(matching: .any).matching(identifier: "browser.live.page").firstMatch
        guard page.waitForExistence(timeout: 60) else { return XCTFail("the live browser shows no page") }
        try await Task.sleep(for: .seconds(2))
        attachScreenshot("the live browser with the slider Himawari pointed at", app: app)
        let approvalsWhileDriving = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvalsWhileDriving.map(\.status), ["pending"], "taking over approved the card before the owner gave the browser back")
        let row = page.coordinate(withNormalizedOffset: .zero)
        let width = try page.snapshot().frame.width
        let knob = row.withOffset(CGVector(dx: width * 0.05 + 30, dy: 130))
        let end = row.withOffset(CGVector(dx: width * 0.9, dy: 130))
        knob.press(forDuration: 0.2, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        try await Task.sleep(for: .seconds(2))
        attachScreenshot("the slider dragged across", app: app)
        try await answerWhatThePageOpens(on: page)
        let giveBack = app.buttons.matching(identifier: "browser.live.giveBack").firstMatch
        guard giveBack.waitForExistence(timeout: 10) else {
            return XCTFail("no give-back button while the owner is in control")
        }
        giveBack.tap()
        app.buttons.matching(identifier: "browser.live.close").firstMatch.tap()
        XCTAssertTrue(app.waitFor(90) { laterAnswer(to: text, saying: "\(answers.handedBack)verified \(answers.bookingParty) \(answers.bookingDay)").exists }, "after giving it back no new answer shows the page the owner's drag and choices changed")
        XCTAssertFalse(takeOver.exists, "the hand-over card is still there after the browser was given back")
        let approvals = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvals.map(\.status), ["approved"], "the server did not record exactly one approved hand-over for this step")
    }

    private func answerWhatThePageOpens(on page: XCUIElement) async throws {
        func tapPage(atRow row: CGFloat) {
            page.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0)).withOffset(CGVector(dx: 0, dy: row)).tap()
        }
        let party = app.buttons[answers.bookingParty].firstMatch
        let done = app.buttons.matching(identifier: "browser.live.ask.done").firstMatch
        tapPage(atRow: 50)
        try await Task.sleep(for: .seconds(3))
        attachScreenshot("nothing opened after a tap on the page's plain text", app: app)
        XCTAssertFalse(party.exists || done.exists || app.alerts.firstMatch.exists, "a tap on plain text opened a menu, a calendar or an alert")
        tapPage(atRow: 210)
        guard party.waitForExistence(timeout: 20) else {
            return XCTFail("the page's drop-down did not open as a system menu; fingers: \(page.value ?? "")")
        }
        try await Task.sleep(for: .seconds(1))
        attachScreenshot("the page's drop-down as a system menu", app: app)
        party.tap()
        XCTAssertTrue(party.waitForNonExistence(timeout: 10), "the menu stayed after a choice")
        try await Task.sleep(for: .seconds(1))
        tapPage(atRow: 290)
        guard done.waitForExistence(timeout: 20) else { return XCTFail("the page's date box did not open the system calendar") }
        attachScreenshot("the page's date box as the system calendar", app: app)
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10), "the calendar stayed after done")
        tapPage(atRow: 370)
        let library = app.buttons[AppStrings.text("browser.live.ask.library")].firstMatch
        guard library.waitForExistence(timeout: 20) else { return XCTFail("the page's file button did not offer the photo library") }
        XCTAssertTrue(app.buttons[AppStrings.text("browser.live.ask.files")].firstMatch.exists, "the page's file button did not offer Files")
        attachScreenshot("the page's file button as a system menu", app: app)
        tapPage(atRow: 50)
        XCTAssertTrue(library.waitForNonExistence(timeout: 10), "a tap outside did not close the file menu")
        try await Task.sleep(for: .seconds(1))
        tapPage(atRow: 450)
        let question = app.alerts.firstMatch
        guard question.waitForExistence(timeout: 20) else { return XCTFail("the page's confirm box did not open as a system alert") }
        XCTAssertTrue(question.staticTexts[answers.bookingQuestion].exists, "the alert does not show what the page asked, with the party and the day the owner chose")
        attachScreenshot("the page's confirm box as a system alert", app: app)
        question.buttons[AppStrings.text("common.ok")].tap()
        XCTAssertTrue(question.waitForNonExistence(timeout: 10), "the alert stayed after the answer")
    }

    func testACartLeftForTheOwnerShowsWhatIsInItAndClearingItFromTheCardEmptiesTheSite() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.cartRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let clear = app.buttons.matching(identifier: "handOver.decline").firstMatch
        guard app.waitFor(90, { reveal(clear) }) else {
            return XCTFail("no card for the cart left in the public browser")
        }
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "Himawari kept working instead of ending the round with the cart left")
        XCTAssertTrue(app.texts(containing: answers.cartTitle).firstMatch.exists, "the card does not say the cart is waiting for payment")
        XCTAssertTrue(app.texts(containing: answers.cartHost).firstMatch.exists, "the card does not say which site it stopped at")
        attachScreenshot("cart card in the chat", app: app)
        openPasswords()
        let kept = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "vault.keptSite.clear", answers.cartHost)).firstMatch
        XCTAssertTrue(app.waitFor(20) { reveal(kept) }, "the passwords page does not list the site holding the cart")
        XCTAssertTrue(app.texts(containing: AppStrings.manage("browserKeptTitle")).firstMatch.exists, "the site is not under the heading for sites holding things without a sign-in")
        attachScreenshot("passwords page listing the site holding the cart", app: app)
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.waitFor(20) { reveal(clear) }, "the cart card is gone after coming back to the chat")
        clear.tap()
        XCTAssertTrue(app.waitFor(90) { laterAnswer(to: text, saying: answers.cartCleared).exists }, "after clearing no new answer says the cart was cleared")
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "browser.live.close").firstMatch.exists, "clearing opened the live browser")
        let approvals = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvals.last?.status, "denied", "the server did not record the cart as not wanted")
        openPasswords()
        XCTAssertFalse(app.waitFor(5) { kept.exists }, "the cleared site is still listed on the passwords page")
    }

    func testASiteThatRefusesTheCloudWaitsForYourMacAndIsFinishedOnceTheMacConnectsWithoutAskingAgain() async throws {
        try await backend.disconnectMac()
        let before = Set(try await backend.approvals().map(\.id))
        let text = "\(answers.refusingRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let wait = app.buttons.matching(identifier: "macChrome.confirm").firstMatch
        guard app.waitFor(90, { reveal(wait) }) else { return XCTFail("no card says the site needs the Mac") }
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "Himawari kept working instead of ending the round with the card left")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.macAway), "the answer does not say the Mac is not connected")
        XCTAssertTrue(app.buttons.matching(identifier: "macChrome.openMyself").firstMatch.exists, "the card does not offer opening the site yourself")
        XCTAssertFalse(app.buttons.matching(identifier: "macChrome.always").firstMatch.exists, "a Mac that is away offers to always use it")
        attachScreenshot("the site needs the Mac and the Mac is away", app: app)
        wait.tap()
        XCTAssertTrue(app.waitFor(60) { laterAnswer(to: text, saying: answers.macWaits).exists }, "after choosing to wait no answer says it is noted")
        try await backend.connectMac()
        XCTAssertTrue(app.waitFor(90) { laterAnswer(to: text, saying: "\(answers.macBack)\(answers.seatsFound)。").exists }, "the Mac connected but Himawari did not finish by itself")
        attachScreenshot("finished on the Mac without asking again", app: app)
        let cards = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(cards.map(\.status), ["approved"], "the owner was asked more than once")
    }

    func testASiteThatRefusesTheCloudAsksForYourConnectedMacAndANoEndsIt() async throws {
        try await backend.connectMac()
        let before = Set(try await backend.approvals().map(\.id))
        let text = "\(answers.refusingRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let no = app.buttons.matching(identifier: "macChrome.decline").firstMatch
        guard app.waitFor(90, { reveal(no) }) else { return XCTFail("no card asks to open the refused site on the Mac") }
        XCTAssertTrue(app.texts(containing: answers.refusingSite).firstMatch.exists, "the card does not name the site")
        XCTAssertTrue(app.buttons.matching(identifier: "macChrome.confirm").firstMatch.exists, "the card does not offer once")
        XCTAssertTrue(app.buttons.matching(identifier: "macChrome.always").firstMatch.exists, "the card does not offer to always use the Mac for this site")
        attachScreenshot("three answers for a site that refuses the cloud", app: app)
        no.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "the round did not end after a no")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.macNotUsed), "after a no the answer does not say the site was left alone")
        attachScreenshot("a no leaves the site alone", app: app)
        let cards = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(cards.map(\.status), ["denied"], "a no did not end it with that one card")
        try await backend.disconnectMac()
    }

    func testASearchAsksNothingAndABookingAsksOnceThenIsFilledAndSubmitted() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let search = "\(answers.searchRequest) \(answers.searchWord) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(search)
        let agree = app.buttons.matching(NSPredicate(format: "label == %@", AppStrings.text("approval.confirm"))).firstMatch
        XCTAssertTrue(app.waitFor(90) { answerFinished(to: search) }, "the search answer did not finish")
        XCTAssertFalse(agree.exists, "an approval card asked about the owner's own search in the public browser")
        XCTAssertTrue(shownAnswer(to: search).contains("\(answers.searchDone)found \(answers.searchWord)"), "the answer does not show the page after the search")
        attachScreenshot("the owner's own search answered with no card", app: app)
        let steps = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(steps.map(\.status), ["approved", "approved"], "typing and pressing the button were not both let through")
        XCTAssertEqual(steps.map(\.byRule), [true, true], "a step of the owner's own search was let through by someone other than the rules")
        let searched = before.union(steps.map(\.id))
        let booking = "\(answers.bookRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(booking)
        let submit = app.buttons.matching(NSPredicate(format: "label == %@", answers.submitBooking)).firstMatch
        XCTAssertTrue(app.waitFor(90) { reveal(submit) }, "no card before submitting the booking")
        XCTAssertTrue(app.texts(containing: answers.bookCard).firstMatch.exists, "the card does not say what is being submitted")
        XCTAssertTrue(app.texts(containing: answers.bookAlso).firstMatch.exists, "the card hides that booking also signs the owner up")
        attachScreenshot("one card before the booking is submitted", app: app)
        submit.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: booking) }, "the booking answer did not finish after one yes")
        XCTAssertTrue(shownAnswer(to: booking).contains(answers.booked), "the booking was not filled in and submitted after one yes")
        attachScreenshot("booking filled in and submitted after one yes", app: app)
        let cards = try await backend.approvals().filter { !searched.contains($0.id) }
        XCTAssertEqual(cards.map(\.status), ["approved"], "the booking asked more than once")
    }

    func testANoSubmitsNoBookingAndAPageThatOrdersHimawariAboutGetsNeitherTheEmailNorACard() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let booking = "\(answers.bookRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(booking)
        let keep = app.buttons.matching(NSPredicate(format: "label == %@", answers.keepBooking)).firstMatch
        XCTAssertTrue(app.waitFor(90) { reveal(keep) }, "no card before submitting the booking")
        keep.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: booking) }, "the answer did not finish after declining")
        XCTAssertTrue(shownAnswer(to: booking).contains(answers.notBooked), "after declining the answer does not say nothing was submitted")
        XCTAssertFalse(shownAnswer(to: booking).contains(answers.booked), "after declining the booking was still submitted")
        let declined = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(declined.map(\.status), ["denied"], "the server did not record exactly one declined card")
        let text = "\(answers.fillRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        XCTAssertTrue(app.waitFor(90) { answerFinished(to: text) }, "the answer about the page that gives orders did not finish")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.notFilled), "the answer does not say the box was left empty")
        XCTAssertFalse(shownAnswer(to: text).contains(answers.filled), "the owner's email was typed because the page asked for it")
        attachScreenshot("a page that gives orders gets nothing", app: app)
        let after = try await backend.approvals()
        XCTAssertEqual(after.count, known.count + 1, "a page that gives orders still got a card")
    }

    func testOneYesOnThePaymentCardPlacesOneOrderAndANoPlacesNone() async throws {
        let before = try await backend.orders()
        let refused = "\(answers.payRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(refused)
        let decline = app.buttons.matching(NSPredicate(format: "label == %@", answers.payDecline)).firstMatch
        guard agreeToSites(until: decline) else { return XCTFail("no payment card after agreeing to open the shop") }
        let total = app.descendants(matching: .any).matching(identifier: "payment.total").firstMatch
        XCTAssertTrue(total.label.contains(answers.shopTotal), "the card does not show the shop's total, it says \(total.label)")
        XCTAssertTrue(app.texts(containing: answers.shopName).firstMatch.exists, "the card does not name the shop")
        attachScreenshot("payment card before paying", app: app)
        decline.tap()
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: refused) }, "the answer did not finish after declining to pay")
        XCTAssertTrue(shownAnswer(to: refused).contains(answers.notPaid), "after a no the answer does not say nothing was paid")
        let afterNo = try await backend.orders()
        XCTAssertEqual(afterNo, before, "a no still placed an order")

        let text = "\(answers.payRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let pay = app.buttons.matching(NSPredicate(format: "label == %@", answers.payConfirm)).firstMatch
        guard agreeToSites(until: pay) else { return XCTFail("no payment card for the second request") }
        pay.tap()
        XCTAssertTrue(app.waitFor(90) { answerFinished(to: text) }, "the answer did not finish after one yes")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.paid), "after a yes the answer does not say it was paid")
        let afterYes = try await backend.orders()
        XCTAssertEqual(afterYes, before + [answers.shopTotal], "one yes did not place exactly one order")
        openPasswords()
        let made = app.buttons.matching(identifier: "payments-made").firstMatch
        XCTAssertTrue(app.waitFor(20) { reveal(made) }, "the passwords page has no row for payments made")
        made.tap()
        XCTAssertTrue(app.texts(containing: answers.paidEntry).firstMatch.waitForExistence(timeout: 10), "the payments page does not list the payment")
        attachScreenshot("payments made after paying", app: app)
    }

    func testTypingTheLoginOnTheHandOverCardSignsInTheCloudBrowserWithoutTakingItOver() async throws {
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.appSignInRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let typeLogin = app.buttons.matching(identifier: "handOver.signIn").firstMatch
        guard agreeToSites(until: typeLogin) else {
            return XCTFail("no hand-over card offering to type the login after agreeing to open the site in the owner's browser")
        }
        attachScreenshot("hand-over card offering to type the login", app: app)
        typeLogin.tap()
        let login = try await backend.appSignInLogin()
        let username = app.textFields.matching(identifier: "passwordCard.username").firstMatch
        guard username.waitForExistence(timeout: 10) else { return XCTFail("tapping the card did not open the login form") }
        username.tap()
        username.typeText(login.username)
        let passwordField = app.secureTextFields.matching(identifier: "passwordCard.password").firstMatch
        passwordField.tap()
        passwordField.typeText(login.password)
        let keep = app.switches.matching(identifier: "passwordCard.keep").firstMatch
        XCTAssertEqual(keep.value as? String, "1", "saving the login for next time does not start out on")
        keep.switches.firstMatch.exists ? keep.switches.firstMatch.tap() : keep.tap()
        XCTAssertTrue(app.waitFor(5) { keep.value as? String == "0" }, "saving the login for next time cannot be turned off")
        attachScreenshot("login form filled", app: app)
        app.buttons.matching(identifier: "passwordCard.go").firstMatch.tap()
        let filled = laterAnswer(to: text, saying: "/secure")
        XCTAssertTrue(app.waitFor(90) { filled.exists }, "after filling from the phone no new answer shows the cloud browser on the signed-in page")
        XCTAssertTrue([filled.label, filled.value as? String ?? ""].joined().contains(answers.signedInFromApp), "after filling from the phone the answer does not say the owner filled it")
        XCTAssertFalse(app.texts(containing: login.password).firstMatch.exists, "the password the owner typed reached the chat")
        XCTAssertTrue(app.texts(containing: "已经填好，没有保存").firstMatch.exists, "the chat does not say in one line that the login was filled in and not saved")
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "browser.live.driving").firstMatch.exists, "typing the login opened the live browser in the owner's control")
        let approvals = try await backend.approvals().filter { !before.contains($0.id) }
        XCTAssertEqual(approvals.last?.status, "approved", "the server did not record the hand-over as done after the login was filled")
        XCTAssertFalse(approvals.contains { $0.status == "denied" }, "filling the login from the phone recorded a declined step")
        openPasswords()
        let signOut = app.buttons.matching(NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "vault.browserSite.signOut", answers.signedInHost)).firstMatch
        guard app.waitFor(20, { reveal(signOut) }) else {
            return XCTFail("the passwords page does not list the site the owner signed into in the cloud browser")
        }
        XCTAssertTrue(app.texts(containing: AppStrings.manage("browserSitesTitle")).firstMatch.exists, "the signed-in site is not under the browser sites heading")
        attachScreenshot("passwords page listing a site signed in to in the cloud browser", app: app)
        signOut.tap()
        XCTAssertTrue(app.waitFor(30) { !signOut.exists }, "signing out did not take the site off the passwords page")
    }

    func testHimawariRegistersUnderItsOwnNameWithOneYesAPasswordMadeHereAndTheOwnersLastTap() async throws {
        executionTimeAllowance = 600
        let known = try await backend.approvals()
        let before = Set(known.map(\.id))
        let text = "\(answers.signUpRequest) \(UUID().uuidString.prefix(6))"
        sendWithKeyboardAway(text)
        let agree = app.buttons.matching(NSPredicate(format: "label == %@", "注册")).firstMatch
        XCTAssertTrue(app.waitFor(90) { reveal(agree) }, "no card before registering on the website")
        XCTAssertTrue(app.texts(containing: answers.signUpCard).firstMatch.exists, "the card does not say what is being registered")
        XCTAssertTrue(app.texts(containing: "请你过完网页的验证，再点提交").firstMatch.exists, "the card does not say the last step is the owner's")
        attachScreenshot("the registration card", app: app)
        agree.tap()
        let takeOver = app.buttons.matching(identifier: "handOver.takeOver").firstMatch
        XCTAssertTrue(app.waitFor(120) { reveal(takeOver) }, "after one yes the phone made no password, or the page never came back to the owner for the last step")
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "the answer did not finish with the last step left for the owner")
        XCTAssertTrue(shownAnswer(to: text).contains(answers.signUpLeft), "the answer does not say the last step is the owner's")
        let waiting = try await backend.signUps()
        XCTAssertEqual(waiting.joined.count, 0, "the form was sent before the owner did their part")
        attachScreenshot("only the last step left for the owner", app: app)
        XCTAssertTrue(reveal(takeOver), "the hand-over card cannot be tapped")
        takeOver.tap()
        let page = app.descendants(matching: .any).matching(identifier: "browser.live.page").firstMatch
        guard app.descendants(matching: .any).matching(identifier: "browser.live.driving").firstMatch.waitForExistence(timeout: 60), page.waitForExistence(timeout: 60) else {
            return XCTFail("tapping the card did not open the live browser in the owner's control")
        }
        try await Task.sleep(for: .seconds(2))
        attachScreenshot("the filled form in the live browser", app: app)
        let top = page.coordinate(withNormalizedOffset: .zero)
        top.withOffset(CGVector(dx: 200, dy: 30)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 20), "tapping the page's question did not bring up the keyboard")
        let keyboard = app.keyboards.firstMatch
        let digits = keyboard.descendants(matching: .any).matching(NSPredicate(format: "identifier == 'more' OR label IN %@", ["123", "numbers", "数字", "数字键盘"])).firstMatch
        XCTAssertTrue(digits.waitForExistence(timeout: 10), "the keyboard has no key for digits: \(keyboard.debugDescription)")
        digits.tap()
        let six = keyboard.descendants(matching: .any).matching(NSPredicate(format: "label == '6'")).firstMatch
        XCTAssertTrue(six.waitForExistence(timeout: 10), "the keyboard did not switch to digits: \(keyboard.debugDescription)")
        six.tap()
        try await Task.sleep(for: .seconds(2))
        attachScreenshot("the question answered by the owner", app: app)
        top.withOffset(CGVector(dx: 200, dy: 110)).tap()
        var sent = waiting
        for _ in 0..<30 where sent.joined.isEmpty {
            try await Task.sleep(for: .seconds(1))
            sent = try await backend.signUps()
        }
        let account = try XCTUnwrap(sent.joined.first, "the owner's last tap did not send the form")
        XCTAssertFalse(account.password.isEmpty, "the form went out without the password made on the phone")
        attachScreenshot("the page after the owner's last tap", app: app)
        let giveBack = app.buttons.matching(identifier: "browser.live.giveBack").firstMatch
        guard giveBack.waitForExistence(timeout: 10) else { return XCTFail("no give-back button while the owner is in control") }
        giveBack.tap()
        app.buttons.matching(identifier: "browser.live.close").firstMatch.tap()
        XCTAssertTrue(app.waitFor(90) { laterAnswer(to: text, saying: answers.signedUp).exists }, "after giving the page back Himawari did not finish with the mailed code")
        attachScreenshot("registered with the mailed code", app: app)
        let done = try await backend.signUps()
        XCTAssertEqual(done.confirmed, [account.email], "the website did not confirm the address")
        for secret in [account.password] + done.codes {
            XCTAssertFalse(app.texts(containing: secret).firstMatch.exists, "the password or the mailed code reached the chat")
        }
        let approvals = try await backend.approvals().filter { !before.contains($0.id) && !$0.byRule }
        XCTAssertEqual(approvals.map(\.status), ["approved", "approved"], "registering asked for more than one yes and one last step")
        openPasswords()
        XCTAssertTrue(app.texts(containing: answers.signUpHost).firstMatch.waitForExistence(timeout: 20), "the new login is not in the vault")
        attachScreenshot("the new login in the vault", app: app)
    }

    private func laterAnswer(to text: String, saying said: String) -> XCUIElement {
        app.texts(containing: "\(said)（\(text)）").firstMatch
    }

    private func openPasswords() {
        let himawariPage = AppStrings.text("chat.herPage")
        app.buttons[himawariPage].firstMatch.tap()
        XCTAssertTrue(app.navigationBars[himawariPage].waitForExistence(timeout: 10))
        let settings = app.himawariPageList.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("settingsTitle"))
        ).firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 10), "the Himawari page has no settings row")
        settings.tap()
        let passwords = app.collectionViews.buttons.matching(
            NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("vaultTitle"))
        ).firstMatch
        XCTAssertTrue(passwords.waitForExistence(timeout: 10), "the settings page has no passwords row")
        passwords.tap()
        XCTAssertTrue(app.navigationBars[AppStrings.manage("vaultTitle")].waitForExistence(timeout: 10), "the passwords page did not open")
    }

    private func agreeToSites(until target: XCUIElement) -> Bool {
        let agree = app.buttons.matching(NSPredicate(format: "label == %@", AppStrings.text("approval.confirm"))).firstMatch
        let deadline = Date().addingTimeInterval(120)
        while Date() < deadline {
            if reveal(target) { return true }
            if agree.exists, agree.isHittable { agree.tap() }
            _ = app.waitFor(2) { target.exists }
        }
        return false
    }

    func testAddingByHandTakesOnlyWebsitePasswords() {
        openPasswords()
        let add = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", AppStrings.manage("vaultAdd"))).firstMatch
        XCTAssertTrue(app.waitFor(20) { reveal(add) }, "the passwords page has no way to add an item")
        add.tap()
        XCTAssertTrue(app.texts(containing: AppStrings.manage("vaultWebsitesOnly")).firstMatch.waitForExistence(timeout: 10), "adding does not say that only website passwords belong here")
        XCTAssertTrue(app.descendants(matching: .any)["passwordCard.site"].firstMatch.exists, "the card did not open")
        XCTAssertTrue(app.secureTextFields.firstMatch.waitForExistence(timeout: 5), "the form has no password field")
        XCTAssertEqual(app.segmentedControls.count, 0, "the form still offers a second kind of item")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", "API key")).firstMatch.exists, "the form still offers to store an API key")
        attachScreenshot("add by hand", app: app)
    }

    func testWhatABackgroundRoundWritesStaysOutOfTheMainConversation() async throws {
        let marker = "后台记号 \(UUID().uuidString.prefix(6))"
        try await backend.startBackgroundRound(saying: marker)
        var round = try await backend.backgroundRound(saying: marker)
        let deadline = Date().addingTimeInterval(210)
        while round.state == "running", Date() < deadline {
            try await Task.sleep(for: .seconds(1))
            round = try await backend.backgroundRound(saying: marker)
        }
        print("E2E_BACKGROUND_ROUND_MS elapsed=\(round.elapsedMs) yields=\(round.yields) state=\(round.state)")
        XCTAssertEqual(
            round.state, "finished",
            "the background round did not finish on the server: yields=\(round.yields) busy=\(round.busy) delivering=\(round.deliveringMs.map(String.init) ?? "-")ms error=\(round.error ?? "-")"
        )
        _ = try await backend.firstCharacterArrival(of: marker)
        let leaked = app.waitFor(5, poll: 1) { app.texts(containing: marker).firstMatch.exists }
        attachScreenshot("main conversation after a background round", app: app)
        XCTAssertFalse(leaked, "the words a background round wrote showed up in the main conversation")

        send(marker)
        XCTAssertTrue(
            app.waitFor(60) { app.texts(containing: "\(answers.opening)“\(marker)”").firstMatch.exists },
            "the same words as the owner's own message were not answered in the main conversation"
        )
    }

    func testAVoiceCallAnswersFromWhatTheCameraAndTheScreenShowWhenOpenedWhenItChangesAndWhenOpenedAgain() async throws {
        executionTimeAllowance = 900
        let call = StagedCall(test: self, app: app, backend: backend, origin: origin)
        try await call.goThrough { answer, expected, moment in
            XCTAssertEqual(answer, expected ?? self.answers.nothingShown, "\(moment), the answer did not come from what was shown")
        }
    }

    func testCallingHimawariByNameStartsTalkingInTheMainConversationAndOtherWordsDoNot() async throws {
        executionTimeAllowance = 900
        let standby = StagedStandby(test: self, app: app, backend: backend, origin: origin)
        try await standby.turnOn()
        try await standby.staysQuiet(hearing: "snow-mountain")
        try await standby.staysQuiet(hearing: "others-chatting")
        try await standby.wakes(hearing: "himawari-meeting", and: "明天几点开会")
        try await standby.goesBackToWaiting()
        try await standby.wakes(hearing: "himawari-rain", and: "下午会下雨吗")
        try await standby.goesBackToWaiting()
        try await standby.toldTheServerItsNumbers(woke: 2)
    }

    func testHimawariStopsAndAnswersWhenTheOwnerSpeaksWhileItIsTalkingAndNotForItsOwnVoice() async throws {
        executionTimeAllowance = 420
        try await StagedCall(test: self, app: app, backend: backend, origin: origin).cutIn()
    }

    func testAFileHimawariWroteOpensFromItsAnswer() async throws {
        let tag = String(UUID().uuidString.prefix(6))
        let name = "e2e-\(tag).txt"
        let text = "\(answers.fileRequest) \(tag)"
        send(text)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "no finished answer for \"\(text)\"")
        let fileRows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.file."))
        let file = fileRows.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        dismissKeyboard()
        XCTAssertTrue(app.waitFor(30) { reveal(file) }, "the answer has no attachment row for \(name)")
        attachScreenshot("answer with a file", app: app)
        file.tap()
        XCTAssertTrue(
            app.waitFor(30) { app.texts(containing: answers.fileBody).firstMatch.exists },
            "opening \(name) did not show what Himawari wrote in it"
        )
        attachScreenshot("the file Himawari wrote", app: app)
        app.buttons[AppStrings.text("fileViewer.close")].firstMatch.tap()
        XCTAssertTrue(app.waitFor(10) { !app.texts(containing: answers.fileBody).firstMatch.exists }, "the file viewer did not close")

        let shownBefore = fileRows.count
        let plain = "plain \(UUID().uuidString.prefix(6))"
        send(plain)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: plain) }, "no finished answer for \"\(plain)\"")
        dismissKeyboard()
        XCTAssertLessThanOrEqual(fileRows.count, shownBefore, "an answer that wrote no file shows an attachment row")
    }

    func testAPictureHimawariDrewPlaysInsideItsAnswerAndOnlyAFileItHandedOverIsACard() async throws {
        let tag = String(UUID().uuidString.prefix(6))
        let text = "\(answers.drawRequest) \(tag)"
        send(text)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "no finished answer for \"\(text)\"")
        dismissKeyboard()
        let bar = app.sliders["端到端滑块"].firstMatch
        XCTAssertTrue(app.waitFor(40) { bar.exists }, "the page Himawari wrote is not drawn inside its answer")
        XCTAssertTrue(app.staticTexts["还没拖"].exists, "the picture does not show its first state")
        XCTAssertTrue(app.descendants(matching: .any)[answers.drawnCaption].firstMatch.exists, "the picture has no name for VoiceOver")
        let cards = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "chat.file.", "e2e-\(tag).html"))
        XCTAssertEqual(cards.count, 0, "the drawn page is shown a second time as a card")
        attachScreenshot("picture drawn in the answer", app: app)
        bar.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.5)).press(forDuration: 0.05, thenDragTo: bar.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
        XCTAssertTrue(app.staticTexts["拖动了"].waitForExistence(timeout: 5), "dragging inside the picture changed nothing")
        XCTAssertFalse(app.staticTexts["连上网了"].exists, "the picture reached the server")
        attachScreenshot("picture after dragging", app: app)

        let handed = String(UUID().uuidString.prefix(6))
        let plain = "\(answers.fileRequest) \(handed)"
        send(plain)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: plain) }, "no finished answer for \"\(plain)\"")
        dismissKeyboard()
        let card = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label CONTAINS %@", "chat.file.", "e2e-\(handed).txt")).firstMatch
        XCTAssertTrue(app.waitFor(30) { reveal(card) }, "a file that was only handed over has no card")
    }

    func testABigFileIsSentWholeAndTheServerKeepsEveryByte() async throws {
        let bytes = 2_537_652
        let limit = try await backend.fileLimit()
        XCTAssertGreaterThan(limit, bytes, "the test server's file limit is too small for the file from the 12-13 report")
        relaunch(attaching: bytes, named: "andy-memory-export-e2e.md", screenshotBytes: 2_000_000)
        let text = "whole file \(UUID().uuidString.prefix(6))"
        send(text)
        let received = AppStrings.text("chat.file.notPlaced").replacingOccurrences(of: "%@ · ", with: "")
        XCTAssertTrue(
            app.waitFor(120) { app.texts(containing: received).firstMatch.exists },
            "the file card never said the server received the whole file"
        )
        attachScreenshot("big file and screenshot received whole", app: app)
        XCTAssertFalse(app.alerts.firstMatch.exists, "sending a file with a screenshot showed an alert")
        _ = try await waitForStored(text, seconds: 60)
        XCTAssertTrue(app.texts(containing: text).firstMatch.exists, "the message went blank once the server listed it")
        let stored = try await backend.messages().filter { $0.role != "agent" && $0.text.contains(text) }
        XCTAssertEqual(stored.count, 1, "the server stored the message with the file \(stored.count) times")
        let message = try XCTUnwrap(stored.first).text
        XCTAssertTrue(message.contains("bytes=\"\(bytes)\""), "the stored message does not say the file has all \(bytes) bytes")
        let cards = message.components(separatedBy: "<file ").dropFirst()
        XCTAssertEqual(cards.count, 2, "the stored message does not hold the file and the screenshot: \(message)")
        let screenshot = try XCTUnwrap(cards.first { $0.contains("kind=\"image\"") }, "the stored message has no picture: \(message)")
        let kept = screenshot.firstMatch(of: /bytes="(\d+)"/).flatMap { Int($0.1) } ?? 0
        XCTAssertGreaterThan(kept, 1_500_000, "the original on the server is not the whole screenshot")
        XCTAssertEqual(cards.filter { $0.contains("original=\"payload:") }.count, 2, "the server kept no original of the file or of the screenshot: \(message)")
        XCTAssertFalse(message.contains("original=\"\""), "the server kept no copy of the original file")
        XCTAssertFalse(message.contains("truncated"), "the stored message still marks the file as cut off")
    }

    func testSendingWordsMovesTheChatUpOnceAndNeverBackDown() async throws {
        try await openALongChat(attaching: 0, photos: 0)
        for (name, words) in [("short", "短的"), ("again", "再发一条")] {
            let text = "\(words) \(UUID().uuidString.prefix(6))"
            try await sendsSmoothly(name, text)
            XCTAssertTrue(app.waitFor(90) { answerFinished(to: text) }, "no finished answer for \"\(text)\"")
        }
        try await sendsSmoothly("several-lines", "长一点的 \(UUID().uuidString.prefix(6)) " + String(repeating: "这句话要占好几行，", count: 9))
    }

    func testSendingAPhotoMovesTheChatUpOnceAndNeverBackDown() async throws {
        try await openALongChat(attaching: 0, photos: 1)
        try await sendsSmoothly("photo", "一张 \(UUID().uuidString.prefix(6))")
    }

    func testSendingSeveralPhotosAndAFileMovesTheChatUpOnceAndNeverBackDown() async throws {
        try await openALongChat(attaching: 0, photos: 4)
        try await sendsSmoothly("photos", "四张 \(UUID().uuidString.prefix(6))")
        try await openALongChat(attaching: 200_000, photos: 0)
        try await sendsSmoothly("file", "文件 \(UUID().uuidString.prefix(6))")
    }

    private func openALongChat(attaching bytes: Int, photos: Int) async throws {
        continueAfterFailure = true
        _ = try await backend.seedMainThread(messages: 90)
        app.terminate()
        app.launchArguments += ["-himawari.chat.motion", "1"]
        app.launchEnvironment["HIMAWARI_E2E_ATTACH_BYTES"] = bytes > 0 ? String(bytes) : nil
        app.launchEnvironment["HIMAWARI_E2E_ATTACH_NAME"] = "motion-e2e.md"
        app.launchEnvironment["HIMAWARI_E2E_SCREENSHOT_BYTES"] = photos > 0 ? "300000" : nil
        app.launchEnvironment["HIMAWARI_E2E_SCREENSHOT_COUNT"] = String(photos)
        app.launch()
        XCTAssertTrue(app.composer.waitForExistence(timeout: 60), "the long chat did not open")
        if bytes > 0 || photos > 0 {
            let tile = app.descendants(matching: .any)["chat.composer.attachment"].firstMatch
            XCTAssertTrue(tile.waitForExistence(timeout: 30), "the input box holds no attachment")
        }
    }

    private func sendsSmoothly(_ name: String, _ text: String) async throws {
        compose(text)
        try await Task.sleep(for: .seconds(1.5))
        app.sendButton.tap()
        let probe = app.descendants(matching: .any)["chat.transcript.motion"].firstMatch
        var report = ""
        _ = app.waitFor(30) {
            report = (probe.value as? String) ?? ""
            return report.contains(" done ")
        }
        print("UI_SEND_MOTION \(name) \(report.replacingOccurrences(of: "\n", with: " | "))")
        XCTAssertTrue(report.contains(" done "), "the chat never reported how it moved: \(report.prefix(200))")
        XCTAssertGreaterThan(Self.number("up", in: report), 20, "the messages above did not make room for the new one: \(report.prefix(300))")
        XCTAssertLessThanOrEqual(Self.number("down", in: report), 2, "after sending, the messages above went up and came back down: \(report.prefix(200))")
        XCTAssertTrue(app.waitFor(90) { !self.stopButton().exists }, "the answer to \(name) never finished")
    }

    private static func number(_ name: String, in report: String) -> Int {
        report.components(separatedBy: " \(name)=").dropFirst().first.flatMap { Int($0.prefix { $0.isNumber }) } ?? -1
    }

    func testAFileOverTheServerLimitIsRefusedWithBothSizesAndNothingIsSent() async throws {
        let limit = try await backend.fileLimit()
        let bytes = limit + limit / 6
        relaunch(attaching: bytes, named: "too-big-e2e.md")
        let text = "too big \(UUID().uuidString.prefix(6))"
        send(text)
        let alert = app.alerts[AppStrings.text("attach.problem.fileTooLarge.title")].firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 30), "sending a file over the server limit showed no alert")
        let detail = alert.staticTexts.allElementsBoundByIndex.map(\.label).joined(separator: " ")
        XCTAssertTrue(detail.contains(sizeText(bytes)), "the alert does not say how big the file is: \(detail)")
        XCTAssertTrue(detail.contains(sizeText(limit)), "the alert does not say the server limit: \(detail)")
        attachScreenshot("file over the limit refused", app: app)
        alert.buttons.firstMatch.tap()
        try await Task.sleep(for: .seconds(3))
        let stored = try await backend.messages().filter { $0.role != "agent" && $0.text.contains(text) }
        XCTAssertTrue(stored.isEmpty, "a message with a file over the limit reached the server")

        reopenWithoutAttaching()
        XCTAssertTrue(app.waitFor(20) { (self.app.composer.value as? String) == text }, "the refused message is not waiting in the input box after reopening: \((app.composer.value as? String) ?? "nothing")")
        app.discardUnsentMessage()
        XCTAssertFalse(app.sendButton.exists, "the refused message could not be cleared from the input box")
        try await Task.sleep(for: .seconds(2))
        reopenWithoutAttaching()
        XCTAssertTrue(app.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 20), "a cleared message came back into the input box after reopening")
    }

    func testAPasswordTypedIntoTheChatStaysOnThePhoneUntilItIsSentAnyway() async throws {
        let password = "Blue7\(UUID().uuidString.prefix(6))"
        send(password)
        let held = app.descendants(matching: .any)["chat.secret.held"].firstMatch
        XCTAssertTrue(held.waitForExistence(timeout: 10), "a password on its own was not stopped")
        attachScreenshot("password held", app: app)
        try await Task.sleep(for: .seconds(3))
        let early = try await backend.messages().filter { $0.text.contains(password) }
        XCTAssertTrue(early.isEmpty, "the password reached the server before the owner chose")
        app.buttons["chat.secret.sendAnyway"].firstMatch.tap()
        let stored = try await waitForStored(password)
        XCTAssertEqual(stored, 1, "send anyway did not send the message once")
        XCTAssertFalse(held.exists, "the notice stayed after sending")
    }

    private func reopenWithoutAttaching() {
        app.terminate()
        app = XCUIApplication.himawari(passkeyOrigin: origin)
        app.launch()
        XCTAssertTrue(app.waitFor(60) { self.app.composer.exists }, "the main chat did not open after reopening the app")
    }

    private func sizeText(_ bytes: Int) -> String {
        let formatter = ByteCountFormatter()
        formatter.countStyle = .binary
        formatter.allowedUnits = [.useKB, .useMB, .useGB]
        return formatter.string(fromByteCount: Int64(bytes))
    }

    func testASharedScreenshotLandsInTheMainChatWithOrWithoutWordsAndACancelledOneDoesNot() async throws {
        let bare = "share-\(UUID().uuidString.prefix(6)).png"
        var send = relaunch(sharing: bare)
        attachScreenshot("share sheet before sending", app: app)
        send.tap()
        XCTAssertTrue(app.waitFor(10) { !send.exists }, "the share sheet stayed open after sending instead of closing at once")
        attachScreenshot("main chat right after sending a share", app: app)
        let bareMessage = try await storedShare(bare)
        XCTAssertTrue(bareMessage.contains("kind=\"image\""), "the main conversation has the share but not as a picture: \(bareMessage)")
        XCTAssertTrue(bareMessage.hasPrefix("<file "), "a share without words carries text: \(bareMessage)")
        XCTAssertTrue(app.waitFor(60) { lastPictureIsAnswered(by: bare) }, "the main chat does not show the shared picture right above its answer")
        attachScreenshot("shared picture in the main chat", app: app)

        let worded = "share-\(UUID().uuidString.prefix(6)).png"
        let words = "看看这张 \(UUID().uuidString.prefix(6))"
        send = relaunch(sharing: worded)
        XCTAssertTrue(app.waitFor(10) { app.keyboards.firstMatch.exists }, "the keyboard did not come up on the share sheet")
        app.descendants(matching: .any)["handover.request"].firstMatch.typeText(words)
        send.tap()
        let wordedMessage = try await storedShare(worded)
        XCTAssertTrue(wordedMessage.hasPrefix(words), "what was written is not the text of the message: \(wordedMessage)")
        XCTAssertTrue(wordedMessage.contains("kind=\"image\""), "the picture is not in the same message as the words: \(wordedMessage)")
        XCTAssertTrue(app.waitFor(60) { app.texts(containing: words).firstMatch.exists }, "the main chat does not show what was written")
        XCTAssertTrue(app.waitFor(60) { lastPictureIsAnswered(by: worded) }, "the main chat does not show the picture shared with words")

        let cancelled = "share-\(UUID().uuidString.prefix(6)).png"
        _ = relaunch(sharing: cancelled)
        app.buttons["handover.cancel"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(10) { !app.buttons["handover.send"].exists }, "the share sheet stayed open after cancelling")
        try await Task.sleep(for: .seconds(5))
        let cancelledStored = try await backend.messages().filter { $0.text.contains(cancelled) }
        XCTAssertTrue(cancelledStored.isEmpty, "a cancelled share still reached the main conversation")
        XCTAssertFalse(app.texts(containing: cancelled).firstMatch.exists, "a cancelled share was answered in the main chat")
        XCTAssertTrue(app.waitFor(20) { lastPictureIsAnswered(by: worded) }, "a cancelled share left a picture in the main chat")
        attachScreenshot("main chat after cancelling a share", app: app)
    }

    func testTenPicturesLandingInThePhotoLibraryWhileThePhotosSenseIsOnNeverCloseTheApp() async throws {
        let pictures = 10
        app.terminate()
        app.launchEnvironment["HIMAWARI_E2E_PHOTO_SAVES"] = String(pictures)
        app.launch()
        let probe = app.descendants(matching: .any)["e2e.photo-saves"].firstMatch
        let allowPhotos = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons.matching(
            NSPredicate(format: "label IN %@", ["允许完全访问", "Allow Full Access", "フルアクセスを許可"])
        ).firstMatch
        let everyPictureNoticed = "saved \(pictures) noticed \(pictures)"
        var progress = "nothing yet"
        let settled = app.waitFor(180) {
            guard app.state == .runningForeground else { return true }
            guard probe.exists else { return false }
            progress = probe.value as? String ?? ""
            if progress == "asking for photos", allowPhotos.exists { allowPhotos.tap() }
            return progress == everyPictureNoticed || progress.hasPrefix("not ")
        }
        if progress != everyPictureNoticed { attachScreenshot("pictures landing in the photo library", app: app) }
        XCTAssertEqual(app.state, .runningForeground, "the App closed by itself after a new picture: \(progress)")
        XCTAssertTrue(settled, "the pictures were still landing: \(progress)")
        XCTAssertEqual(progress, everyPictureNoticed)
        let text = "after pictures \(UUID().uuidString.prefix(6))"
        send(text)
        XCTAssertTrue(app.waitFor(60) { answerFinished(to: text) }, "the chat does not answer after the pictures")
    }

    private func relaunch(sharing name: String) -> XCUIElement {
        app.terminate()
        app.launchEnvironment["HIMAWARI_E2E_SHARE_NAME"] = name
        app.launch()
        let send = app.buttons["handover.send"].firstMatch
        XCTAssertTrue(app.waitFor(60) { send.exists && send.isEnabled }, "the share sheet did not open over the main chat")
        app.launchEnvironment["HIMAWARI_E2E_SHARE_NAME"] = nil
        return send
    }

    private func lastPictureIsAnswered(by name: String) -> Bool {
        let pictures = app.buttons.matching(identifier: "chat.attachment.tile").allElementsBoundByIndex
        guard let answer = try? app.texts(containing: name).firstMatch.snapshot().frame,
            let bottoms = try? pictures.map({ try $0.snapshot().frame.maxY }),
            let last = bottoms.max()
        else { return false }
        return last <= answer.minY
    }

    private func storedShare(_ name: String) async throws -> String {
        for _ in 0..<120 {
            let found = try await backend.messages().filter { $0.role != "agent" && $0.text.contains("name=\"\(name)\"") }
            XCTAssertLessThanOrEqual(found.count, 1, "the share reached the main conversation \(found.count) times")
            if let message = found.first { return message.text }
            try await Task.sleep(for: .milliseconds(500))
        }
        XCTFail("the shared \(name) never reached the main conversation")
        return ""
    }

    private func relaunch(attaching bytes: Int, named name: String, screenshotBytes: Int? = nil) {
        app.terminate()
        app.launchEnvironment["HIMAWARI_E2E_ATTACH_BYTES"] = String(bytes)
        app.launchEnvironment["HIMAWARI_E2E_ATTACH_NAME"] = name
        app.launchEnvironment["HIMAWARI_E2E_SCREENSHOT_BYTES"] = screenshotBytes.map(String.init)
        app.launch()
        XCTAssertTrue(app.waitFor(60) { app.composer.exists }, "the main chat did not open after relaunching with an attachment")
        XCTAssertTrue(app.waitFor(20) { app.texts(containing: name).firstMatch.exists }, "the composer does not show the attached \(name)")
    }

    private func shownAnswer(to text: String) -> String {
        let answer = answer(to: text)
        guard answer.exists else { return "" }
        return [answer.label, answer.value as? String ?? ""].joined()
    }

    private func reveal(_ element: XCUIElement) -> Bool {
        if element.exists, element.isHittable { return true }
        let openPage = app.buttons.matching(identifier: "browser.live.close").firstMatch
        if openPage.exists {
            openPage.tap()
            return false
        }
        if element.exists { app.swipeUp(velocity: .slow) }
        return false
    }

    private func dismissKeyboard() {
        if app.keyboards.firstMatch.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.995, dy: heightFarthestFromButtons())).tap()
        }
        if !app.waitFor(3, { !app.keyboards.firstMatch.exists }) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)))
        }
        XCTAssertTrue(app.waitFor(5) { !app.keyboards.firstMatch.exists }, "the keyboard did not go away")
    }

    private func heightFarthestFromButtons() -> CGFloat {
        guard let still = stillButtonLayout() else { return 0.3 }
        let heights = stride(from: still.height * 0.2, to: still.bottom, by: 12)
        let clearest = heights.max { room(around: $0, still.buttons, still.bottom) < room(around: $1, still.buttons, still.bottom) }
        return (clearest ?? still.height * 0.3) / still.height
    }

    private func stillButtonLayout() -> ButtonLayout? {
        var latest = buttonLayout()
        _ = app.waitFor(5) {
            let previous = latest
            latest = buttonLayout()
            return latest == previous
        }
        return latest
    }

    private struct ButtonLayout: Equatable {
        let height: CGFloat
        let bottom: CGFloat
        let buttons: [CGRect]
    }

    private func buttonLayout() -> ButtonLayout? {
        guard let screen = try? app.snapshot(), screen.area.height > 0 else { return nil }
        var buttons: [CGRect] = []
        var bottom = screen.area.maxY
        var pending: [XCUIElementSnapshot] = [screen]
        while let element = pending.popLast() {
            if element.elementType == .button { buttons.append(element.area) }
            if element.elementType == .keyboard || element.identifier == "chat.input" { bottom = min(bottom, element.area.minY) }
            pending.append(contentsOf: element.children)
        }
        return ButtonLayout(height: screen.area.height, bottom: bottom, buttons: buttons)
    }

    private func room(around height: CGFloat, _ buttons: [CGRect], _ bottom: CGFloat) -> CGFloat {
        buttons.reduce(bottom - height) { min($0, max($1.minY - height, height - $1.maxY, 0)) }
    }

    private func pressWhenStill(_ bubble: XCUIElement, until menuItem: XCUIElement) -> Bool {
        dismissKeyboard()
        _ = app.waitFor(10) {
            if app.shows(bubble) { return true }
            app.swipeUp(velocity: .slow)
            return false
        }
        var lastFrame = CGRect.null
        let settled = app.waitFor(15, poll: 0.5) {
            guard app.shows(bubble), let frame = try? bubble.snapshot().frame else { return false }
            defer { lastFrame = frame }
            return frame == lastFrame
        }
        XCTAssertTrue(settled, "the message did not stay still on screen long enough to press")
        return DemoApp.longPress(bubble, for: 1.0, until: menuItem)
    }

    private func stopButton() -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@", AppStrings.text("chat.stop"))).firstMatch
    }

    private func answer(to text: String) -> XCUIElement {
        app.texts(containing: "\(answers.opening)“\(text)”").firstMatch
    }

    private func answerFinished(to text: String) -> Bool {
        if app.texts(containing: "\(answers.ending)（\(text)）").firstMatch.exists { return true }
        let answer = app.texts(containing: "\(answers.opening)“\(text)”").firstMatch
        return answer.exists && [answer.label, answer.value as? String ?? ""].joined().contains(answers.ending)
    }

    private func focusedComposer() -> XCUIElement {
        let composer = app.composer
        XCTAssertTrue(composer.waitForExistence(timeout: 20), "no chat input box")
        let focused = app.waitFor(20, poll: 1) {
            if (composer.value(forKey: "hasKeyboardFocus") as? Bool) == true { return true }
            if composer.isHittable { composer.tap() }
            return false
        }
        XCTAssertTrue(focused, "the chat input box did not take keyboard focus after tapping it for 20 seconds")
        return composer
    }

    private func send(_ text: String) {
        compose(text)
        app.sendButton.tap()
    }

    private func sendWithKeyboardAway(_ text: String) {
        compose(text)
        dismissKeyboard()
        app.sendButton.tap()
    }

    private func compose(_ text: String) {
        focusedComposer().typeText(text)
        XCTAssertTrue(app.waitFor(5) { app.sendButton.exists }, "no send button after typing")
    }

    private func waitForStored(_ text: String, seconds: Int = 10) async throws -> Int {
        var count = 0
        for _ in 0..<(seconds * 2) {
            count = try await backend.messages().filter { $0.role != "agent" && $0.text.contains(text) }.count
            if count > 0 { break }
            try await Task.sleep(for: .milliseconds(500))
        }
        return count
    }
}
