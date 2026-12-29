import XCTest

@MainActor
final class ChatPasswordTests: XCTestCase {
    private let password = "Blue7River"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testAPasswordStopsBeforeItIsSentAndGoesIntoTheVaultInstead() {
        let app = DemoApp.launch("next-24-chat-password")
        write(password, in: app)
        let held = element("chat.secret.held", in: app)
        XCTAssertTrue(held.waitForExistence(timeout: 5), "a password on its own was not stopped")
        XCTAssertEqual(held.label, SourceText.zh("HimawariChat", "secret.held.whole"))
        attachScreenshot("password-held", app: app)
        XCTAssertFalse(said(password, in: app).exists, "the password is already in the chat")
        checkTouchSizes(["chat.secret.sendAnyway", "chat.secret.keep"], in: app)

        app.buttons["chat.secret.keep"].firstMatch.tap()
        let site = element("vaultKeep.site", in: app)
        XCTAssertTrue(site.waitForExistence(timeout: 5), "saving the password opened no card")
        let save = app.buttons["vaultKeep.save"].firstMatch
        XCTAssertFalse(save.isEnabled, "a password can be saved without its site")
        site.tap()
        site.typeText("example.com")
        attachScreenshot("password-card", app: app)
        let hidden = app.secureTextFields["vaultKeep.password"].firstMatch
        XCTAssertTrue(hidden.exists, "the card has no hidden password field")
        XCTAssertLessThanOrEqual(hidden.frame.maxY, save.frame.minY, "the save button covers the password field")
        XCTAssertEqual(shownOutsideTheInput(password, in: app), [], "the card shows the password in plain text")
        XCTAssertTrue(save.isHittable, "the keyboard covers the save button")
        XCTAssertTrue(app.buttons["vaultKeep.cancel"].firstMatch.isHittable, "the keyboard covers the cancel button")
        XCTAssertTrue(app.waitFor(5) { save.isEnabled }, "the password moved into the card cannot be saved")
        save.tap()
        XCTAssertTrue(app.waitFor(5) { !site.exists }, "the card stayed after saving")
        XCTAssertTrue(app.waitFor(5) { !app.buttons["chat.send"].exists }, "the password is still in the input")
        XCTAssertFalse(held.exists, "the input still says a password is held")
        XCTAssertFalse(said(password, in: app).exists, "the saved password was sent")
        attachScreenshot("password-kept", app: app)
    }

    func testAPasswordInsideASentenceIsTakenOutAndTheRestIsSent() {
        let app = DemoApp.launch("next-24-chat-password-inside")
        let held = element("chat.secret.held", in: app)
        XCTAssertTrue(held.waitForExistence(timeout: 10), "a password inside a sentence was not stopped")
        XCTAssertEqual(held.label, SourceText.zh("HimawariChat", "secret.held.inside"))
        attachScreenshot("password-inside", app: app)
        app.buttons["chat.secret.keep"].firstMatch.tap()
        let site = element("vaultKeep.site", in: app)
        XCTAssertTrue(site.waitForExistence(timeout: 5), "saving the password opened no card")
        site.tap()
        site.typeText("example.com")
        app.buttons["vaultKeep.save"].firstMatch.tap()
        let rest = "密码是" + SourceText.zh("HimawariChat", "secret.standing") + "，看看有没有新券"
        XCTAssertTrue(said(rest, in: app).waitForExistence(timeout: 10), "the rest of the sentence was not sent")
        XCTAssertFalse(said(password, in: app).exists, "the password was sent with the rest")
        attachScreenshot("password-rest-sent", app: app)
    }

    func testChangingTheWordsLetsGoAndSendAnywaySendsThemAsWritten() {
        let app = DemoApp.launch("next-24-chat-password")
        write("RTX4090", in: app)
        let held = element("chat.secret.held", in: app)
        XCTAssertTrue(held.waitForExistence(timeout: 5), "a model number on its own was not stopped")
        element("chat.input", in: app).typeText("a")
        XCTAssertTrue(app.waitFor(3) { !held.exists }, "the notice stayed after the words changed")
        app.buttons["chat.send"].firstMatch.tap()
        XCTAssertTrue(held.waitForExistence(timeout: 5), "the changed words were not looked at again")
        app.buttons["chat.secret.sendAnyway"].firstMatch.tap()
        XCTAssertTrue(said("RTX4090a", in: app).waitForExistence(timeout: 5), "send anyway did not send the words as written")
        XCTAssertFalse(held.exists, "the notice stayed after sending")
    }

    func testOrdinaryMessagesAreSentWithoutStopping() {
        for words in ["好的", "帮我查 RTX4090 多少钱", "密码是什么时候改的？"] {
            let app = DemoApp.launch("next-24-chat-password")
            write(words, in: app)
            XCTAssertTrue(said(words, in: app).waitForExistence(timeout: 5), "“\(words)” was not sent")
            XCTAssertFalse(element("chat.secret.held", in: app).exists, "“\(words)” was stopped")
            app.terminate()
        }
    }

    func testTheNoticeAndItsButtonsFitAtTheLargestText() {
        let app = DemoApp.launch("next-24-chat-password-inside", textSize: DemoApp.largestText)
        XCTAssertTrue(element("chat.secret.held", in: app).waitForExistence(timeout: 10), "a password inside a sentence was not stopped")
        checkTouchSizes(["chat.secret.sendAnyway", "chat.secret.keep"], in: app)
        attachScreenshot("password-largest-text", app: app)
    }

    private func write(_ words: String, in app: XCUIApplication) {
        let field = element("chat.input", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat has no input")
        field.tap()
        field.typeText(words)
        let send = app.buttons["chat.send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 5), "writing did not bring up send")
        send.tap()
    }

    private func shownOutsideTheInput(_ words: String, in app: XCUIApplication) -> [String] {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier != %@ AND (label CONTAINS %@ OR value CONTAINS %@)", "chat.input", words, words))
            .allElementsBoundByIndex
            .map { "\($0.elementType.rawValue) \($0.identifier)" }
    }

    private func said(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier != %@ AND label CONTAINS %@", "chat.input", words)).firstMatch
    }

    private func checkTouchSizes(_ ids: [String], in app: XCUIApplication) {
        for id in ids {
            let button = app.buttons[id].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5), "there is no \(id) button")
            XCTAssertTrue(button.isHittable, "\(id) cannot be touched")
            XCTAssertGreaterThanOrEqual(min(button.frame.width, button.frame.height), 43.5, "\(id) can only be touched within \(button.frame.size)")
        }
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }
}
