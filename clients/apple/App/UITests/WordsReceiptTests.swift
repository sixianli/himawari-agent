import XCTest

@MainActor
final class WordsReceiptTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testAChangeSaidMidJobSaysWhichJobTookItAndFromWhichStep() {
        let app = DemoApp.launch("next-24-words-joined")
        let receipt = receipt(in: app)
        XCTAssertTrue(receipt.waitForExistence(timeout: 10), "the words said mid-job have no receipt")
        XCTAssertEqual(app.buttons.matching(identifier: "chat.receipt").count, 1, "the words that started the job carry a receipt too")
        XCTAssertTrue(receipt.label.contains(joined("做一个戳泡泡的小游戏")), "the receipt does not name the job: \(receipt.label)")
        XCTAssertTrue(receipt.label.contains("12:28"), "the receipt does not say when: \(receipt.label)")
        XCTAssertGreaterThan(receipt.frame.minY, labelled("泡泡要粉色和黄色", in: app).frame.minY, "the receipt is not under the words")
        XCTAssertTrue(DemoApp.isFingerSized(receipt.frame.height), "the receipt is too small to tap")
        attachScreenshot("a change said mid-job", app: app)
        receipt.tap()
        XCTAssertTrue(app.navigationBars[text("receipt.title")].waitForExistence(timeout: 5), "tapping the receipt opened nothing")
        XCTAssertTrue(labelled("做到「写游戏页面」时", in: app).waitForExistence(timeout: 5), "the page does not say from which step")
        attachScreenshot("where the words went", app: app)
        app.buttons["receipt.apart"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.receipt(in: app).exists && self.receipt(in: app).label.contains(self.text("receipt.separate")) }, "the receipt did not follow the correction: \(self.receipt(in: app).label)")
        attachScreenshot("answered on its own after the correction", app: app)
    }

    func testAnotherMatterIsNeverSaidToHaveJoinedTheJobAndCanBeMovedIntoIt() {
        let app = DemoApp.launch("next-24-words-separate")
        let receipt = receipt(in: app)
        XCTAssertTrue(receipt.waitForExistence(timeout: 10), "a separate question says nothing about the job")
        XCTAssertEqual(receipt.label, text("receipt.separate"))
        XCTAssertFalse(labelled(joinedLead, in: app).exists, "a question about the weather is said to have joined the job")
        XCTAssertTrue(labelled("在写游戏页面", in: app).exists, "the job no longer shows it is going on")
        attachScreenshot("another matter answered on its own", app: app)
        receipt.tap()
        let changes = app.buttons["receipt.changes"].firstMatch
        XCTAssertTrue(changes.waitForExistence(timeout: 5), "a wrong guess cannot be corrected")
        XCTAssertFalse(app.buttons["receipt.apart"].exists, "words already on their own offer to be set apart")
        attachScreenshot("a separate matter opened", app: app)
        changes.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.receipt(in: app).exists && self.receipt(in: app).label.contains(self.joinedLead) }, "the receipt did not follow the correction: \(self.receipt(in: app).label)")
    }

    func testWordsNotHeardYetSayWhyAndNeverSayTheyJoined() {
        for (scene, key) in [("next-24-words-held", "receipt.waiting"), ("next-24-words-just-done", "receipt.jobDone")] {
            let app = DemoApp.launch(scene)
            let receipt = receipt(in: app)
            XCTAssertTrue(receipt.waitForExistence(timeout: 10), "\(scene) shows no receipt")
            XCTAssertEqual(receipt.label, text(key))
            XCTAssertFalse(labelled(joinedLead, in: app).exists, "\(scene) says the words joined before they were heard")
            attachScreenshot(scene, app: app)
            app.terminate()
        }
    }

    private var joinedLead: String { text("receipt.joined").components(separatedBy: "%@")[0] }

    private func joined(_ job: String) -> String { joinedLead + job }

    private func text(_ key: String) -> String { SourceText.zh(module, key) }

    private func receipt(in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(identifier: "chat.receipt").firstMatch
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
