import XCTest

@MainActor
final class WordsReceiptTests: XCTestCase {
    private let module = "HimawariChat"
    private let game = "做一个戳泡泡的小游戏"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testAChangeSaidMidJobSaysItWasHeardAndTheMenuSaysWhereItWentAndSetsItApart() {
        let app = DemoApp.launch("next-24-words-joined")
        let receipt = receipt(in: app)
        XCTAssertTrue(receipt.waitForExistence(timeout: 10), "the words said mid-job do not say they were heard")
        XCTAssertEqual(receipt.label, text("receipt.heard"))
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "chat.receipt").count, 1, "the words that started the job carry a receipt too")
        XCTAssertGreaterThan(receipt.frame.minY, labelled("泡泡要粉色和黄色", in: app).frame.minY, "the receipt is not under the words")
        attachScreenshot("a change said mid-job", app: app)
        choose(text("receipt.title"), fromTheMenuOf: "泡泡要粉色和黄色", in: app)
        XCTAssertTrue(app.navigationBars[text("receipt.title")].waitForExistence(timeout: 5), "the menu does not open where the words went")
        XCTAssertTrue(labelled(game, in: app).exists, "the page does not name the job")
        XCTAssertTrue(labelled("做到「写游戏页面」时", in: app).waitForExistence(timeout: 5), "the page does not say from which step")
        attachScreenshot("where the words went", app: app)
        app.navigationBars[text("receipt.title")].buttons.firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.navigationBars[self.text("receipt.title")].exists }, "the page did not close")
        choose(text("receipt.apart"), fromTheMenuOf: "泡泡要粉色和黄色", in: app)
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !self.receipt(in: app).exists }, "words set apart still say the job heard them")
        attachScreenshot("answered on its own after the correction", app: app)
    }

    func testAnotherMatterCarriesNoReceiptAndCanBeMovedIntoTheJob() {
        let app = DemoApp.launch("next-24-words-separate")
        XCTAssertTrue(labelled("在写游戏页面", in: app).waitForExistence(timeout: 10), "the job no longer shows it is going on")
        XCTAssertTrue(labelled("4 到 11 度", in: app).exists, "the weather was not answered")
        XCTAssertFalse(receipt(in: app).exists, "a question about the weather says something about the job: \(receipt(in: app).label)")
        attachScreenshot("another matter answered on its own", app: app)
        let words = labelled("明天东京几度", in: app)
        let into = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", text("receipt.changes.job").components(separatedBy: "%@")[0] + game)).firstMatch
        XCTAssertTrue(DemoApp.longPress(words, for: 1.5, until: into), "a wrong guess cannot be corrected from the words")
        XCTAssertFalse(app.buttons[text("receipt.apart")].exists, "words already on their own offer to be set apart")
        attachScreenshot("the menu of words answered on their own", app: app)
        into.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.receipt(in: app).exists }, "the words moved into the job do not say they were heard")
        XCTAssertEqual(receipt(in: app).label, text("receipt.heard"))
    }

    func testWordsThatStartedAJobOfferNothingToCorrect() {
        let app = DemoApp.launch("04-chat")
        let copy = app.buttons[text("chat.menu.copy")].firstMatch
        let words = labelled("周五去大阪", in: app)
        XCTAssertTrue(words.waitForExistence(timeout: 10), "the ordinary chat did not open")
        XCTAssertTrue(DemoApp.longPress(words, for: 1.5, until: copy), "long-pressing the words opened no menu")
        for key in ["receipt.apart", "receipt.title"] {
            XCTAssertFalse(app.buttons[text(key)].exists, "\(text(key)) is offered although no other job was going on")
        }
    }

    func testWordsNotHeardYetSayWhyAndNeverSayTheyWereHeard() {
        for (scene, key) in [("next-24-words-held", "receipt.waiting"), ("next-24-words-just-done", "receipt.jobDone")] {
            let app = DemoApp.launch(scene)
            let receipt = receipt(in: app)
            XCTAssertTrue(receipt.waitForExistence(timeout: 10), "\(scene) shows no receipt")
            XCTAssertEqual(receipt.label, text(key))
            XCTAssertFalse(labelled(text("receipt.heard"), in: app).exists, "\(scene) says the words were heard before they were")
            attachScreenshot(scene, app: app)
            app.terminate()
        }
    }

    private func choose(_ title: String, fromTheMenuOf words: String, in app: XCUIApplication) {
        let item = app.buttons[title].firstMatch
        XCTAssertTrue(DemoApp.longPress(labelled(words, in: app), for: 1.5, until: item), "long-pressing the words did not offer \(title)")
        item.tap()
    }

    private func text(_ key: String) -> String { SourceText.zh(module, key) }

    private func receipt(in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: "chat.receipt").firstMatch
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
