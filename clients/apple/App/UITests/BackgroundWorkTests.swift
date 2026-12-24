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

    func testTheOnlineComputerPageShowsWhatWentInWhereItWentAndWhatCameBack() {
        let round = DemoApp.launch("online-computer-round")
        let entry = round.descendants(matching: .any).matching(identifier: "tasks.subthread").firstMatch
        XCTAssertTrue(entry.waitForExistence(timeout: 10), "the round does not list the online computer")
        XCTAssertTrue(entry.label.contains(SourceText.zh(module, "online.title")), "the row does not say it is an online computer: \(entry.label)")
        entry.tap()
        XCTAssertTrue(shown("www.e-stat.go.jp", in: round).waitForExistence(timeout: 5), "the page does not name a site it reached")
        XCTAssertTrue(shown("东京房租.csv", in: round).exists, "the page does not name a file it brought back")
        XCTAssertTrue(shown(SourceText.zh(module, "online.putAway"), in: round).exists, "the page does not say the computer was put away")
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
        XCTAssertTrue(button.waitForExistence(timeout: 10), "the subthread page has no exchanges row")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(button, in: app), "could not scroll to the exchanges row")
        return button
    }
}
