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
        let site = element("passwordCard.site", in: app)
        XCTAssertTrue(site.waitForExistence(timeout: 5), "saving the password opened no card")
        let save = app.buttons["passwordCard.go"].firstMatch
        XCTAssertFalse(save.isEnabled, "a password can be saved without its site")
        site.tap()
        site.typeText("example.com")
        attachScreenshot("password-card", app: app)
        let hidden = app.secureTextFields["passwordCard.password"].firstMatch
        XCTAssertTrue(hidden.exists, "the card has no hidden password field")
        XCTAssertLessThanOrEqual(hidden.frame.maxY, save.frame.minY, "the save button covers the password field")
        XCTAssertEqual(shownOutsideTheInput(password, in: app), [], "the card shows the password in plain text")
        XCTAssertTrue(save.isHittable, "the keyboard covers the save button")
        XCTAssertTrue(app.buttons["passwordCard.cancel"].firstMatch.isHittable, "the keyboard covers the cancel button")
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
        let site = element("passwordCard.site", in: app)
        XCTAssertTrue(site.waitForExistence(timeout: 5), "saving the password opened no card")
        site.tap()
        site.typeText("example.com")
        app.buttons["passwordCard.go"].firstMatch.tap()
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
        for words in ["好的", "帮我查 RTX4090 多少钱", "密码是什么时候改的？", "sunflower"] {
            let app = DemoApp.launch("next-24-chat-password")
            write(words, in: app)
            XCTAssertTrue(said(words, in: app).waitForExistence(timeout: 5), "“\(words)” was not sent")
            XCTAssertFalse(element("chat.secret.held", in: app).exists, "“\(words)” was stopped")
            app.terminate()
        }
    }

    func testAPlainWordStopsWhileACardWaitsAndGoesIntoThatCard() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        XCTAssertTrue(app.buttons["handOver.signIn"].firstMatch.waitForExistence(timeout: 10), "no card is waiting for a password")
        write("sunflower", in: app)
        let held = element("chat.secret.held", in: app)
        XCTAssertTrue(held.waitForExistence(timeout: 5), "a word that may answer the waiting card was not stopped")
        let keep = app.buttons["chat.secret.keep"].firstMatch
        XCTAssertEqual(keep.label, SourceText.zh("HimawariChat", "secret.keep.card"))
        attachScreenshot("word-held-for-card", app: app)
        keep.tap()
        let username = element("passwordCard.username", in: app)
        XCTAssertTrue(username.waitForExistence(timeout: 5), "the waiting card did not open")
        XCTAssertTrue(element("passwordCard.title", in: app).label.contains("sign-in.example.com"), "the card does not name the site that is waiting")
        XCTAssertFalse(element("passwordCard.site", in: app).exists, "the card asks which site although one is waiting")
        XCTAssertEqual(app.switches["passwordCard.keep"].firstMatch.value as? String, "1", "saving for next time does not start out on")
        username.tap()
        username.typeText("demo")
        attachScreenshot("word-in-the-card", app: app)
        XCTAssertEqual(shownOutsideTheInput("sunflower", in: app), [], "the card shows the password in plain text")
        app.buttons["passwordCard.go"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !username.exists }, "the card stayed after it was filled in")
        XCTAssertTrue(app.waitFor(5) { !app.buttons["handOver.signIn"].exists }, "the card in the chat still waits")
        XCTAssertFalse(held.exists, "the input still says a password is held")
        XCTAssertFalse(said("sunflower", in: app).exists, "the password was sent")
    }

    func testCancellingTheCardKeepsItWaitingAndAChangedPageOffersToTakeOver() {
        let app = DemoApp.launch("next-20-chat-hand-over-live")
        let open = app.buttons["handOver.signIn"].firstMatch
        let username = element("passwordCard.username", in: app)
        XCTAssertTrue(DemoApp.tap(open, until: username), "the card did not open")
        app.buttons["passwordCard.cancel"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !username.exists }, "cancel left the card open")
        XCTAssertTrue(open.exists, "cancel took the card out of the chat")
        XCTAssertTrue(DemoApp.tap(open, until: username), "the card did not open again")
        let takeOver = app.buttons["passwordCard.takeOver"].firstMatch
        XCTAssertFalse(takeOver.exists, "taking over is offered before anything went wrong")
        username.tap()
        username.typeText("page-changed")
        app.secureTextFields["passwordCard.password"].firstMatch.tap()
        app.secureTextFields["passwordCard.password"].firstMatch.typeText(password)
        app.buttons["passwordCard.go"].firstMatch.tap()
        XCTAssertTrue(takeOver.waitForExistence(timeout: 5), "nothing offers another way when the page cannot be filled")
        attachScreenshot("card-page-changed", app: app)
        takeOver.tap()
        XCTAssertTrue(app.buttons["browser.live.close"].firstMatch.waitForExistence(timeout: 10), "taking over did not open the browser")
    }

    func testALockedFileAsksForItsPasswordOnlyAndAWrongOneIsAskedAgain() {
        let app = DemoApp.launch("next-24-chat-password-for-file")
        let open = app.buttons["handOver.signIn"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the locked file left no card in the chat")
        XCTAssertEqual(open.label, "输入密码")
        attachScreenshot("file-asks-in-chat", app: app)
        let field = app.secureTextFields["passwordCard.password"].firstMatch
        XCTAssertTrue(DemoApp.tap(open, until: field), "the card did not open")
        XCTAssertTrue(element("passwordCard.title", in: app).label.contains("12 月工资单.pdf"), "the card does not name the file")
        XCTAssertEqual(app.switches["passwordCard.keep"].firstMatch.value as? String, "0", "saving a file password does not start out off")
        for other in ["passwordCard.username", "passwordCard.site", "passwordCard.useSaved"] {
            XCTAssertFalse(element(other, in: app).exists, "a file password asks for \(other)")
        }
        let go = app.buttons["passwordCard.go"].firstMatch
        XCTAssertFalse(go.isEnabled, "an empty password can be used")
        field.tap()
        field.typeText("wrong")
        go.tap()
        XCTAssertTrue(app.texts(containing: "密码不对").firstMatch.waitForExistence(timeout: 5), "a wrong password is not said to be wrong")
        XCTAssertTrue(field.exists, "a wrong password closed the card")
        attachScreenshot("file-wrong-password", app: app)
        field.tap()
        field.typeText(password)
        go.tap()
        XCTAssertTrue(app.waitFor(5) { !field.exists && !open.exists }, "the card stayed after the file opened")
        XCTAssertFalse(said(password, in: app).exists, "the password was sent")
    }

    func testASavedPasswordOpensTheNextFileWithoutTyping() {
        let app = DemoApp.launch("next-31-chat-password-for-file-saved")
        let open = app.buttons["handOver.signIn"].firstMatch
        let useSaved = app.buttons["passwordCard.useSaved"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the locked file left no card in the chat")
        XCTAssertTrue(DemoApp.tap(open, until: useSaved), "the card does not offer the saved password")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "the keyboard came up although nothing has to be typed")
        attachScreenshot("file-offers-saved-password", app: app)
        checkTouchSizes(["passwordCard.useSaved"], in: app)
        useSaved.tap()
        XCTAssertTrue(app.waitFor(5) { !useSaved.exists && !open.exists }, "the card stayed after the saved password opened the file")
    }

    func testWhenNoSavedPasswordFitsTheCardAsksForItOnce() {
        let app = DemoApp.launch("next-31-chat-password-for-file-unfit")
        let open = app.buttons["handOver.signIn"].firstMatch
        let useSaved = app.buttons["passwordCard.useSaved"].firstMatch
        XCTAssertTrue(open.waitForExistence(timeout: 10), "the locked file left no card in the chat")
        XCTAssertTrue(DemoApp.tap(open, until: useSaved), "the card does not offer the saved password")
        useSaved.tap()
        XCTAssertTrue(app.texts(containing: AppStrings.manage("passwordCardNoneFit")).firstMatch.waitForExistence(timeout: 5), "nothing says that no saved password fits")
        XCTAssertFalse(useSaved.exists, "the saved passwords that do not fit are offered again")
        attachScreenshot("file-no-saved-password-fits", app: app)
        let field = app.secureTextFields["passwordCard.password"].firstMatch
        field.tap()
        field.typeText(password)
        app.buttons["passwordCard.go"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !field.exists && !open.exists }, "a typed password does not open the file after that")
    }

    func testSavingAPasswordFirstAlreadyNamesTheSiteAndNotNowTakesTheCardAway() {
        let app = DemoApp.launch("next-24-chat-password-for-vault")
        let open = app.buttons["handOver.signIn"].firstMatch
        let site = element("passwordCard.site", in: app)
        XCTAssertTrue(open.waitForExistence(timeout: 10), "wanting to hand over a password left no card")
        XCTAssertTrue(DemoApp.tap(open, until: site), "the card did not open")
        XCTAssertEqual(site.value as? String, "library.example.jp", "the site is not filled in already")
        attachScreenshot("save-a-password-first", app: app)
        app.buttons["passwordCard.cancel"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !site.exists }, "cancel left the card open")
        app.buttons["handOver.decline"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !open.exists }, "not now left the card in the chat")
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
