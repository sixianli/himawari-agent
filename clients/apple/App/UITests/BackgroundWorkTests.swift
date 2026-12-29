import XCTest

@MainActor
final class BackgroundWorkTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testTheCapsuleOpensBackgroundWorkAndShowsOnlyWhenThereIsSome() {
        let none = DemoApp.launch("next-8-background-none")
        XCTAssertTrue(none.descendants(matching: .any)["chat.input"].firstMatch.waitForExistence(timeout: 10), "the chat did not open")
        XCTAssertFalse(capsule(in: none).exists, "the chat shows the background work capsule with nothing running in the background")
        none.terminate()
        let app = DemoApp.launch("next-8-background")
        let pill = capsule(in: app)
        XCTAssertTrue(pill.waitForExistence(timeout: 10), "the chat does not show the background work capsule")
        XCTAssertTrue(pill.label.contains(SourceText.zh(module, "background.waiting").replacingOccurrences(of: "%d", with: "1")), "the capsule does not say one job waits for the owner: \(pill.label)")
        XCTAssertTrue(pill.label.contains(SourceText.zh(module, "background.waiting.all").replacingOccurrences(of: "%d", with: "2")), "the capsule does not say how many jobs are going: \(pill.label)")
        pill.tap()
        let title = app.navigationBars[SourceText.zh(module, "tasks.door")]
        XCTAssertTrue(title.waitForExistence(timeout: 5), "tapping the capsule did not open the tasks page")
        XCTAssertTrue(app.staticTexts[SourceText.zh(module, "background.underWay")].firstMatch.exists, "the tasks page does not say what is under way")
        app.navigationBars.buttons["完成"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the close button did not close the tasks page")
        XCTAssertTrue(pill.isHittable, "the capsule is gone after closing background work")
    }

    func testTheCapsuleStillSaysItsWordsAtTheLargestTextSize() {
        func words(in app: XCUIApplication) -> (waiting: CGRect, all: CGRect, warning: CGRect, pill: CGRect) {
            defer { app.terminate() }
            let pill = capsule(in: app)
            XCTAssertTrue(pill.waitForExistence(timeout: 10), "the chat does not show the background work capsule")
            let waiting = app.staticTexts[SourceText.zh(module, "background.waiting").replacingOccurrences(of: "%d", with: "1")].firstMatch
            let all = app.staticTexts[SourceText.zh(module, "background.waiting.all").replacingOccurrences(of: "%d", with: "2")].firstMatch
            let warning = app.staticTexts[SourceText.zh(module, "background.capsule.over").replacingOccurrences(of: "%d", with: "1")].firstMatch
            XCTAssertTrue(waiting.exists && all.exists && warning.exists, "the capsule does not show what waits for the owner, how many jobs are going and the budget warning")
            return (waiting.frame, all.frame, warning.frame, pill.frame)
        }
        let usual = words(in: DemoApp.launch("next-8-background"))
        let largest = words(in: DemoApp.launch("next-8-background", textSize: DemoApp.largestText))
        for (name, before, after) in [("jobs waiting for the owner", usual.waiting, largest.waiting), ("number of jobs", usual.all, largest.all), ("budget warning", usual.warning, largest.warning)] {
            XCTAssertTrue(TextGrowth(standard: before.size, largest: after.size).showsEveryWord, "the \(name) is cut off at the largest text size: \(before.size) became \(after.size)")
            XCTAssertTrue(largest.pill.contains(after), "the \(name) sticks out of the capsule at the largest text size: \(after) in \(largest.pill)")
        }
    }

    func testWhatAJobIsDoingIsReadableAtTheLargestTextSize() {
        func doing(in app: XCUIApplication) -> CGRect {
            defer { app.terminate() }
            let words = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "正在写给酒店的信")).firstMatch
            XCTAssertTrue(DemoApp.waitUntil(timeout: 10) { DemoApp.scrollUntilOnScreen(words, in: app) }, "background work does not say what the job is doing")
            attachScreenshot("what a job is doing", app: app)
            return words.frame
        }
        let usual = doing(in: DemoApp.launch("next-8-background-own"))
        let largest = doing(in: DemoApp.launch("next-8-background-own", textSize: DemoApp.largestText))
        XCTAssertTrue(TextGrowth(standard: usual.size, largest: largest.size).showsEveryWord, "what the job is doing is cut off at the largest text size: \(usual.size) became \(largest.size)")
    }

    func testEverySubthreadInBackgroundWorkOpensAPageYouCanGoBackFrom() throws {
        let app = DemoApp.launch("next-8-background-sheet")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "background work is not a system list")
        Thread.sleep(forTimeInterval: 1)
        try DemoApp.openEveryRow(in: page, of: app, named: "background work", atLeast: 5, leavingAlone: [SourceText.zh(module, "background.stopJob")])
    }

    func testSwipingLeftStopsASubthreadAndEverythingBelowItButNotTheOneAbove() {
        let app = DemoApp.launch("next-8-background-sheet")
        let stopped = SourceText.zh(module, "background.tag.stopped")
        let middle = row("比三家航空公司的价格", in: app)
        XCTAssertTrue(middle.waitForExistence(timeout: 10), "the second-layer subthread is not listed")
        XCTAssertFalse(middle.label.contains(stopped), "the second-layer subthread shows stopped before stopping")
        middle.swipeLeft()
        let stop = app.buttons[SourceText.zh(module, "background.stop")].firstMatch
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "swiping left on a running subthread shows no stop button")
        stop.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.row("比三家航空公司的价格", in: app).label.contains(stopped) }, "the swiped subthread did not show stopped")
        XCTAssertTrue(row("查行李额", in: app).label.contains(stopped), "the subthread below the stopped one kept going")
        XCTAssertFalse(row("订去大阪的机票", in: app).label.contains(stopped), "stopping a lower subthread stopped the one above it")
        XCTAssertFalse(row("订梅田附近的酒店", in: app).label.contains(stopped), "stopping one subthread stopped its sibling")
    }

    private func row(_ title: String, in app: XCUIApplication) -> XCUIElement {
        app.collectionViews.firstMatch.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    }

    func testHimawarisOwnWorkSaysWhatItIsBasedOnAndStopsFromItsPage() {
        let app = DemoApp.launch("next-8-background-own")
        let himawari = SourceText.zh(module, "background.startedBy.himawari")
        let owner = SourceText.zh(module, "background.startedBy.owner")
        let own = row("看航班改了影响什么", in: app)
        XCTAssertTrue(own.waitForExistence(timeout: 10), "Himawari's own work is not listed")
        XCTAssertTrue(own.label.contains(himawari), "the row does not say Himawari thought of it: \(own.label)")
        attachScreenshot("background-own-list", app: app)
        own.tap()
        let origin = app.descendants(matching: .any)["subthread.origin"].firstMatch
        XCTAssertTrue(origin.waitForExistence(timeout: 5), "the page does not say what the work is based on")
        XCTAssertTrue(origin.label.contains("航空公司来信说航班改到 21:40 到"), "the page shows another basis: \(origin.label)")
        XCTAssertFalse(app.descendants(matching: .any)["subthread.outcome"].exists, "unfinished work already says whether the owner was told")
        let stop = app.buttons["subthread.stop"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(stop, in: app), "Himawari's own work has no stop button on its page")
        attachScreenshot("background-own-page", app: app)
        stop.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !stop.exists }, "the stop button stayed after stopping")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.row("看航班改了影响什么", in: app).label.contains(SourceText.zh(self.module, "background.tag.stopped")) }, "the stopped work does not show stopped in the list")
        XCTAssertFalse(row("看航班改了影响什么", in: app).label.contains("正在写给酒店的信"), "the stopped work still says it is writing")
        attachScreenshot("background-own-stopped", app: app)
        let asked = row("比较三家宠物保险", in: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(asked, in: app), "the owner's own request is not listed")
        XCTAssertTrue(asked.label.contains(owner), "the owner's own request is not marked as theirs: \(asked.label)")
        XCTAssertFalse(asked.label.contains(himawari), "the owner's own request is marked as Himawari's idea")
        attachScreenshot("background-asked-row", app: app)
    }

    func testFinishedOwnWorkSaysWhetherTheOwnerWasToldAndWhyNot() {
        let app = DemoApp.launch("next-8-background-own")
        let outcome = app.descendants(matching: .any)["subthread.outcome"].firstMatch
        let quiet = row("看停电通知影响什么", in: app)
        XCTAssertTrue(app.collectionViews.firstMatch.waitForExistence(timeout: 10), "the tasks page has no list")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(quiet, in: app), "the quiet work is not listed")
        quiet.tap()
        XCTAssertTrue(outcome.waitForExistence(timeout: 5), "the page does not say the owner was not told")
        attachScreenshot("background-own-quiet-page", app: app)
        XCTAssertTrue(outcome.label.contains(SourceText.zh(module, "background.own.keptQuiet")), "wrong outcome: \(outcome.label)")
        XCTAssertTrue(outcome.label.contains("没影响"), "the reason for keeping quiet is missing: \(outcome.label)")
        XCTAssertFalse(app.buttons["subthread.stop"].exists, "finished work can still be stopped")
        app.navigationBars.buttons.firstMatch.tap()
        let told = row("看签证材料还差什么", in: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(told, in: app), "could not go back to the list")
        told.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { outcome.exists && outcome.label.contains(SourceText.zh(self.module, "background.own.told")) }, "the page does not say the owner was told in the chat")
        attachScreenshot("background-own-told-page", app: app)
        app.navigationBars.buttons.firstMatch.tap()
        let asked = row("比较三家宠物保险", in: app)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(asked, in: app), "the owner's own request is not listed")
        asked.tap()
        XCTAssertTrue(app.descendants(matching: .any)["subthread.crumbs"].firstMatch.waitForExistence(timeout: 5), "the owner's request did not open")
        attachScreenshot("background-asked-page", app: app)
        XCTAssertFalse(app.descendants(matching: .any)["subthread.origin"].exists, "the owner's own request claims to be Himawari's idea")
        XCTAssertFalse(outcome.exists, "the owner's own request says whether they were told")
    }

    func testTheExchangesOpenAndClose() {
        let titles = SourceText.zh(module, keysStartingWith: "background.exchange.")
        XCTAssertFalse(titles.isEmpty, "no background.exchange.* strings in \(module)")
        let shown = NSPredicate(format: "label IN %@", titles)
        let closed = DemoApp.launch("next-8-background-subthread")
        let toggle = exchangesButton(in: closed)
        XCTAssertFalse(closed.staticTexts.matching(shown).firstMatch.exists, "the exchanges are open before tapping")
        toggle.tap()
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(closed.staticTexts.matching(shown).firstMatch, in: closed), "tapping the exchanges row did not open them")
        closed.terminate()
        let open = DemoApp.launch("next-8-background-exchanges")
        let header = exchangesButton(in: open)
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(open.staticTexts.matching(shown).firstMatch, in: open), "the exchanges page did not open with the exchanges showing")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(header, in: open), "could not scroll back to the exchanges row")
        header.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !open.staticTexts.matching(shown).firstMatch.exists }, "tapping the exchanges row did not close them")
    }

    func testTheOnlineComputerPageShowsWhatWentInWhereItWentAndWhatCameBack() {
        let round = DemoApp.launch("online-computer-round")
        let entry = round.descendants(matching: .any).matching(identifier: "tasks.subthread").firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "the round does not list the online computer")
        XCTAssertTrue(entry.label.contains(SourceText.zh(module, "online.title")), "the row does not say it is an online computer: \(entry.label)")
        entry.tap()
        XCTAssertTrue(shown("www.e-stat.go.jp", in: round).waitForExistence(timeout: 5), "the page does not name a site it reached")
        XCTAssertTrue(shown("东京房租.csv", in: round).exists, "the page does not name a file it brought back")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(shown(SourceText.zh(module, "online.putAway"), in: round), in: round), "the page does not say the computer was put away")
        XCTAssertFalse(shown(SourceText.zh(module, "online.blocked"), in: round).exists, "nothing was blocked, yet the page has a blocked section")
    }

    func testTheOnlineComputerPageShowsTheOwnersFileAndWhatWasBlocked() {
        let app = DemoApp.launch("online-computer-blocked")
        XCTAssertTrue(shown("想读的书.xlsx", in: app).waitForExistence(timeout: 10), "the page does not name the owner's file that went in")
        XCTAssertTrue(shown(SourceText.zh(module, "online.site.only"), in: app).exists, "the page does not say the computer was limited to the sites on the card")
        XCTAssertTrue(shown("library.example.jp/reserve", in: app).exists, "the page does not name the blocked submission")
        XCTAssertTrue(shown(SourceText.zh(module, "online.blocked.leaves"), in: app).exists, "the page does not say why it was blocked")
    }

    func testTheOnlineComputerConsentCardsSayWhereAndOfferTheirOwnButtons() {
        let file = DemoApp.launch("online-computer-file-card")
        XCTAssertTrue(file.buttons["放进去"].waitForExistence(timeout: 10), "the file card has no confirm button of its own")
        XCTAssertTrue(file.buttons["不要"].exists, "the file card has no decline button of its own")
        XCTAssertTrue(shown("library.example.jp", in: file).exists, "the file card does not say which site it can reach")
        XCTAssertTrue(shown("电脑和里面的文件一起删掉", in: file).exists, "the file card does not say what happens afterwards")
        file.terminate()
        let submit = DemoApp.launch("online-computer-submit-card")
        XCTAssertTrue(submit.buttons["发布"].waitForExistence(timeout: 10), "the submit card has no confirm button of its own")
        XCTAssertTrue(submit.buttons["先不发"].exists, "the submit card has no decline button of its own")
        XCTAssertTrue(shown("任何有链接的人", in: submit).exists, "the submit card does not say who can see it")
        XCTAssertFalse(submit.buttons["放进去"].exists, "the submit card offers the file card's button")
    }

    private func shown(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.texts(containing: text).firstMatch
    }

    private func capsule(in app: XCUIApplication) -> XCUIElement {
        app.buttons["chat.backgroundWork"].firstMatch
    }

    private func exchangesButton(in app: XCUIApplication) -> XCUIElement {
        let prefix = SourceText.zh(module, "background.exchanges.count").components(separatedBy: "%d")[0]
        let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
        XCTAssertTrue(app.descendants(matching: .any)["subthread.crumbs"].firstMatch.waitForExistence(timeout: 10), "the subthread page did not open")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(button, in: app), "the subthread page has no exchanges row")
        return button
    }

    private func text(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
    }

    func testARoundSaysWhatEachStepDidAndHowItEndedWithoutOpeningAnyOfThem() {
        let app = DemoApp.launch("next-8-step-results")
        let rows = app.buttons.matching(identifier: "tasks.step")
        XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10), "the round lists no steps")
        let tally = String(format: SourceText.zh(module, "tasks.round.tallyFailed"), SourceText.zh(module, "tasks.round.steps"), 5, 1)
        XCTAssertTrue(text(tally, in: app).exists, "the heading does not say how many steps there were and how many did not work")
        for said in ["看看手机能办哪些事", "你在大阪梅田一带", "晚上 6 点 9°C，到 11 点降到 6°C，一直多云", String(format: SourceText.zh(module, "tasks.step.failedBecause"), "预报网站 6 秒没有回应")] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(text(said, in: app), in: app), "the list does not say \(said)")
        }
        let unwritten = rows.matching(NSPredicate(format: "label BEGINSWITH %@", "查大阪今晚有没有天气警报")).firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(unwritten, in: app), "the step without a written result is missing")
        XCTAssertEqual(unwritten.label, "查大阪今晚有没有天气警报, \(SourceText.zh(module, "tasks.step.done"))", "a step without a written result says more than whether it was done")
        for hidden in ["device_action", "web_read", "UPSTREAM_TIMEOUT", "{"] {
            XCTAssertFalse(text(hidden, in: app).exists, "\(hidden) shows in the list of steps")
        }
    }

    func testAStepShowsItsResultAndKeepsEverythingElseInTheFullRecord() {
        let app = DemoApp.launch("next-8-step-results")
        let failed = app.buttons.matching(identifier: "tasks.step").matching(NSPredicate(format: "label CONTAINS %@", "官方预报")).firstMatch
        let record = app.buttons["tasks.step.record"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(failed, in: app), "the step that did not work is missing")
        XCTAssertTrue(DemoApp.tap(failed, until: record), "the step does not open or offers no full record")
        XCTAssertTrue(text(SourceText.zh(module, "tasks.step.why"), in: app).exists, "the step does not say why it did not work")
        XCTAssertTrue(text("预报网站 6 秒没有回应", in: app).exists, "the reason is missing")
        XCTAssertTrue(text(SourceText.zh(module, "tasks.step.failed"), in: app).exists, "the step does not say it did not work")
        for hidden in ["web_read", "UPSTREAM_TIMEOUT", "weather.example.com"] {
            XCTAssertFalse(text(hidden, in: app).exists, "\(hidden) shows before the full record is opened")
        }
        XCTAssertTrue(DemoApp.tap(record, until: text("web_read", in: app)), "the full record does not name the tool")
        for kept in ["UPSTREAM_TIMEOUT", "6000", "weather.example.com"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(text(kept, in: app), in: app), "\(kept) is missing from the full record")
        }
    }

    func testAStepShowsTheContentFirstAndTheRawDataAsATreeThatFolds() throws {
        let app = DemoApp.launch("next-8-step-json")
        XCTAssertTrue(text("今天的向日葵都朝着窗户开", in: app).waitForExistence(timeout: 10), "the step does not show what the page said")
        for name in ["作者", "喜欢", "从哪来的", "取回时间", "交给工具的内容"] {
            XCTAssertTrue(DemoApp.scrollUntilOnScreen(text(name, in: app), in: app), "\(name) is missing from the readable step")
        }
        for hidden in ["只能当作资料", "truncated", "markdown", "{"] {
            XCTAssertFalse(text(hidden, in: app).exists, "\(hidden) shows in the readable step")
        }
        let raw = app.buttons["原始数据"].firstMatch
        XCTAssertTrue(DemoApp.scrollBackUntilOnScreen(raw, in: app), "the step offers no raw data")
        raw.tap()
        XCTAssertTrue(text("truncated", in: app).waitForExistence(timeout: 5), "the raw data leaves fields out")
        let packed = text("status  4", in: app)
        let copy = app.buttons["复制"].firstMatch
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(copy, in: app), "the raw data ends without a copy button")
        XCTAssertTrue(packed.isHittable, "the JSON packed inside a string did not open up")
        XCTAssertFalse(text("今天的向日葵都朝着窗户开", in: app).exists, "the raw data opens every level at once")
        XCTAssertTrue(DemoApp.tap(packed, until: text("今天的向日葵都朝着窗户开", in: app)), "a folded level does not open")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(text("likes", in: app), in: app), "the opened level leaves fields out")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(copy, in: app), "the raw data cannot be copied")
        copy.tap()
        XCTAssertTrue(app.buttons["已复制"].firstMatch.waitForExistence(timeout: 2), "copying does not say it copied")
    }

    func testAStepWhoseResultIsPlainWordsOffersNoRawData() throws {
        let app = DemoApp.launch("next-8-step-words")
        XCTAssertTrue(app.staticTexts["12"].firstMatch.waitForExistence(timeout: 10), "the step does not show what came back")
        XCTAssertTrue(text("ls | wc -l", in: app).waitForExistence(timeout: 5), "the step does not show what the tool was given")
        XCTAssertFalse(app.buttons["原始数据"].firstMatch.exists, "plain words offer a raw data view")
    }
}
