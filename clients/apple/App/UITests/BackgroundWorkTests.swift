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
        XCTAssertTrue(pill.label.contains("在查三家的托运行李额"), "the capsule does not say what the most recently active subthread is doing: \(pill.label)")
        pill.tap()
        let title = app.navigationBars[SourceText.zh(module, "background.title")]
        XCTAssertTrue(title.waitForExistence(timeout: 5), "tapping the capsule did not open background work")
        app.buttons[SourceText.zh(module, "process.sheet.close")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the close button did not close background work")
        XCTAssertTrue(pill.isHittable, "the capsule is gone after closing background work")
    }

    func testEverySubthreadInBackgroundWorkOpensAPageYouCanGoBackFrom() throws {
        let app = DemoApp.launch("next-8-background-sheet")
        let page = app.collectionViews.firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "background work is not a system list")
        Thread.sleep(forTimeInterval: 1)
        try DemoApp.openEveryRow(in: page, of: app, named: "background work", atLeast: 5)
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

    func testTheExchangesOpenAndClose() {
        let titles = SourceText.zh(module, keysStartingWith: "background.exchange.")
        XCTAssertFalse(titles.isEmpty, "no background.exchange.* strings in \(module)")
        let shown = NSPredicate(format: "label IN %@", titles)
        let closed = DemoApp.launch("next-8-background-subthread")
        let toggle = exchangesButton(in: closed)
        XCTAssertFalse(closed.staticTexts.matching(shown).firstMatch.exists, "the exchanges are open before tapping")
        toggle.tap()
        XCTAssertTrue(closed.staticTexts.matching(shown).firstMatch.waitForExistence(timeout: 5), "tapping the exchanges row did not open them")
        closed.terminate()
        let open = DemoApp.launch("next-8-background-exchanges")
        let header = exchangesButton(in: open)
        XCTAssertTrue(open.staticTexts.matching(shown).firstMatch.waitForExistence(timeout: 5), "the exchanges page did not open with the exchanges showing")
        header.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !open.staticTexts.matching(shown).firstMatch.exists }, "tapping the exchanges row did not close them")
    }

    private func capsule(in app: XCUIApplication) -> XCUIElement {
        app.buttons["chat.backgroundWork"].firstMatch
    }

    private func exchangesButton(in app: XCUIApplication) -> XCUIElement {
        let prefix = SourceText.zh(module, "background.exchanges.count").components(separatedBy: "%d")[0]
        let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the subthread page has no exchanges row")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(button, in: app), "could not scroll to the exchanges row")
        return button
    }

    private func text(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch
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
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(text("likes", in: app), in: app), "the JSON packed inside a string did not open up")
        let copy = app.buttons["复制"].firstMatch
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
