import XCTest

@MainActor
final class PhoneCallTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    private func words(_ said: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", said)).firstMatch
    }

    func testBothSidesAreWrittenOutAndTheSoundStaysOffUntilAsked() throws {
        let app = DemoApp.launch("next-23-phone-live")
        XCTAssertTrue(words("那天只剩 20 点半了", in: app).waitForExistence(timeout: 10), "the shop's words are not written out")
        XCTAssertTrue(words("我是替林打电话的 AI", in: app).exists, "Himawari's words are not written out")
        XCTAssertFalse(app.staticTexts["phone.live.question"].exists, "a call without a question asks one")
        XCTAssertTrue(app.buttons["phone.live.hangup"].isHittable, "there is no way to hang up")
        let sound = app.descendants(matching: .any)["phone.live.sound"].firstMatch
        XCTAssertEqual(sound.value as? String, "0", "the sound is on before anyone asked")
        sound.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { sound.value as? String == "1" }, "the sound did not turn on")
    }

    func testATypedNoteJoinsTheCall() throws {
        let app = DemoApp.launch("next-23-phone-live")
        let note = app.descendants(matching: .any)["phone.live.note"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10), "there is nowhere to tell it what to say")
        XCTAssertFalse(app.buttons["phone.live.send"].isEnabled, "an empty note can be sent")
        note.tap()
        note.typeText("counter")
        app.buttons["phone.live.send"].tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { self.words("counter", in: app).exists && !app.buttons["phone.live.send"].isEnabled }, "the note did not join the call")
    }

    func testAQuestionShowsTheOfferedTimeAndGoesAwayOnceAnswered() throws {
        let app = DemoApp.launch("next-23-phone-live-question")
        let question = app.staticTexts["phone.live.question"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "the shop's offer is not asked")
        XCTAssertTrue(question.label.contains("20:30"), "the question does not name the time: \(question.label)")
        XCTAssertTrue(app.buttons["phone.live.no"].exists, "there is no way to say no")
        app.buttons["phone.live.yes"].tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !question.exists }, "the question stayed after it was answered")
    }

    func testAtTheLargestTextEveryButtonStaysWholeAndTheQuestionCanBeRead() throws {
        for scene in ["next-23-phone-live", "next-23-phone-live-question"] {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            let window = app.windows.firstMatch.frame
            let hangUp = app.buttons["phone.live.hangup"]
            XCTAssertTrue(hangUp.waitForExistence(timeout: 10), "\(scene): there is no way to hang up")
            for name in ["phone.live.sound", "phone.live.speak", "phone.live.hangup"] {
                let button = app.descendants(matching: .any)[name].firstMatch
                XCTAssertTrue(window.contains(button.frame), "\(scene): \(name) is off the screen at \(button.frame)")
                XCTAssertGreaterThan(button.frame.width, button.frame.height, "\(scene): \(name) is squeezed to one letter per line")
            }
            XCTAssertTrue(hangUp.isHittable, "\(scene): hanging up is covered")
            attachScreenshot("\(scene)-largest-text", app: app)
            app.terminate()
        }
        let app = DemoApp.launch("next-23-phone-live-question", textSize: DemoApp.largestText)
        let yes = app.buttons["phone.live.yes"]
        XCTAssertTrue(yes.waitForExistence(timeout: 10), "the shop's offer cannot be answered")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { yes.isHittable }, "the page did not move to the shop's question")
        yes.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !app.staticTexts["phone.live.question"].exists }, "the question stayed after it was answered")
    }

    func testTakingOverHidesTheWriterAndHandsBack() throws {
        let app = DemoApp.launch("next-23-phone-live")
        let speak = app.buttons["phone.live.speak"]
        let note = app.descendants(matching: .any)["phone.live.note"].firstMatch
        XCTAssertTrue(speak.waitForExistence(timeout: 10), "there is no way to take over")
        XCTAssertTrue(note.exists, "there is nowhere to tell it what to say before taking over")
        speak.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { speak.label.contains("交还给它") && !note.exists }, "taking over changed nothing: \(speak.label)")
        XCTAssertTrue(app.buttons["phone.live.hangup"].isHittable, "there is no way to hang up while speaking")
        speak.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { speak.label.contains("我来说") && note.exists }, "handing back changed nothing: \(speak.label)")
        app.terminate()

        let elsewhere = DemoApp.launch("next-23-phone-live-speaking")
        let taken = elsewhere.buttons["phone.live.speak"]
        XCTAssertTrue(taken.waitForExistence(timeout: 10), "the call did not open")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !taken.isEnabled }, "two devices can speak at once")
        XCTAssertTrue(elsewhere.buttons["phone.live.hangup"].isEnabled, "a call taken over elsewhere cannot be hung up here")
    }

    func testTheLockScreenCardNamesTheShopAndTheTimeAndOnlyHangsUpACallThatIsStillOn() throws {
        let app = DemoApp.launch("next-23-phone-lock-screen")
        let words = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "鮨みなと", "1:24"))
        XCTAssertTrue(words.firstMatch.waitForExistence(timeout: 10), "the card does not say who it is calling and for how long")
        XCTAssertEqual(app.buttons.matching(identifier: "phone.card.hangUp").count, 2, "a call that is over still offers to hang up, or one that is on does not")
        attachScreenshot("phone-lock-screen", app: app)
    }

    func testTheCardBeforeACallSaysEverythingAndDialsStraightIntoTheCall() throws {
        let app = DemoApp.launch("next-23-chat-phone-card")
        let agree = app.descendants(matching: .any)["phone-card-agree"].firstMatch
        XCTAssertTrue(agree.waitForExistence(timeout: 10), "the card does not say what may be agreed to")
        XCTAssertTrue(agree.label.contains("18:00 到 19:30"), "the card does not name the times: \(agree.label)")
        let opening = app.descendants(matching: .any)["phone-card-opening"].firstMatch
        XCTAssertTrue(opening.label.contains("AI"), "the first words do not say it is an AI: \(opening.label)")
        let language = app.buttons["phone-card-language"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(language, in: app), "the Japanese words cannot be reached")
        language.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { opening.label.contains("お忙しいところ") }, "the Japanese words did not show")
        attachScreenshot("phone-card-opening-in-japanese", app: app)
        XCTAssertFalse(app.staticTexts["approval.warning"].exists, "a call inside the monthly limit warns about it")
        let dial = app.buttons["打过去"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(dial, in: app), "the card has no way to agree")
        dial.tap()
        XCTAssertTrue(app.buttons["phone.live.hangup"].waitForExistence(timeout: 10), "agreeing to a call right now did not open it")
    }

    func testChangingTheCardShowsTheNewTermsAndALaterCallDoesNotOpen() throws {
        let app = DemoApp.launch("next-23-chat-phone-card-later")
        let when = app.descendants(matching: .any)["phone-card-when"].firstMatch
        XCTAssertTrue(when.waitForExistence(timeout: 10), "the card does not say when it calls")
        XCTAssertTrue(when.label.contains("最多 2 次"), "the card does not say how often it tries: \(when.label)")
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(app.staticTexts["approval.warning"], in: app), "a call that may go over the limit does not say so")
        let tells = app.descendants(matching: .any)["phone-card-tells"].firstMatch
        XCTAssertTrue(tells.label.contains("过敏"), "the card does not list what it will say: \(tells.label)")
        let change = app.buttons["phone-card-change"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(change, in: app), "the card cannot be changed")
        change.tap()
        let tell = app.switches["phone-card-tell-0"]
        XCTAssertTrue(tell.waitForExistence(timeout: 5), "the change page did not open")
        attachScreenshot("phone-card-change", app: app)
        XCTAssertTrue(DemoApp.flip(tell, to: "0"), "what it may say cannot be turned off")
        app.buttons["完成"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { tells.exists && !tells.label.contains("过敏") }, "the card still says what was turned off")
        let dial = app.buttons["打过去"]
        XCTAssertTrue(DemoApp.scrollUntilOnScreen(dial, in: app), "the card has no way to agree")
        dial.tap()
        XCTAssertFalse(app.buttons["phone.live.hangup"].waitForExistence(timeout: 2), "a call planned for tomorrow opened as if it were ringing")
    }
}
