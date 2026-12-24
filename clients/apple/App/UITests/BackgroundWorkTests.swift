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

    func testTheCapsuleStillSaysItsWordsAtTheLargestTextSize() {
        func words(in app: XCUIApplication) -> (task: CGRect, count: CGRect, warning: CGRect, pill: CGRect) {
            defer { app.terminate() }
            let pill = capsule(in: app)
            XCTAssertTrue(pill.waitForExistence(timeout: 10), "the chat does not show the background work capsule")
            let task = app.staticTexts["在查三家的托运行李额"].firstMatch
            let warning = app.staticTexts[SourceText.zh(module, "background.capsule.over").replacingOccurrences(of: "%d", with: "1")].firstMatch
            let count = app.staticTexts[SourceText.zh(module, "background.capsule.andMore").replacingOccurrences(of: "%d", with: "2")].firstMatch
            XCTAssertTrue(task.exists && count.exists && warning.exists, "the capsule does not show the task, how many tasks there are and the budget warning")
            return (task.frame, count.frame, warning.frame, pill.frame)
        }
        let usual = words(in: DemoApp.launch("next-8-background"))
        let largest = words(in: DemoApp.launch("next-8-background", textSize: DemoApp.largestText))
        for (name, before, after) in [("task", usual.task, largest.task), ("number of tasks", usual.count, largest.count), ("budget warning", usual.warning, largest.warning)] {
            XCTAssertTrue(TextGrowth(standard: before.size, largest: after.size).showsEveryWord, "the \(name) is cut off at the largest text size: \(before.size) became \(after.size)")
            XCTAssertTrue(largest.pill.contains(after), "the \(name) sticks out of the capsule at the largest text size: \(after) in \(largest.pill)")
        }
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
}
