import XCTest

@MainActor
final class VoiceCallTests: XCTestCase {
    private let module = "HimawariChat"
    private let touch: CGFloat = 44
    private let slack: CGFloat = 0.5

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheWaveIsOnlyThereWhenTheServerOffersCallsAndSendTakesItsPlaceOnceSomethingIsWritten() {
        let without = DemoApp.launch("04-chat")
        XCTAssertTrue(without.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 10), "the chat has no input bar")
        XCTAssertFalse(without.buttons["voice.start"].exists, "a chat whose server has no voice offers to talk")
        without.terminate()

        let app = DemoApp.launch("voice-1-entry")
        let wave = app.buttons["voice.start"].firstMatch
        checkTouchSizes(["chat.attach", "chat.microphone", "voice.start"], in: app)
        XCTAssertEqual(wave.label, SourceText.zh(module, "voice.start"))
        XCTAssertGreaterThan(wave.frame.midX, app.buttons["chat.microphone"].firstMatch.frame.midX, "the wave is not the rightmost button")
        attachScreenshot("voice-entry", app: app)
        element("chat.input", in: app).tap()
        element("chat.input", in: app).typeText("hi")
        XCTAssertTrue(app.buttons["chat.send"].firstMatch.waitForExistence(timeout: 5), "writing did not bring up send")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 3) { !wave.exists }, "the wave stayed beside send")
    }

    func testACallStartsMutesLetsYouTypeAndEndsWithoutLeavingTheChat() {
        let app = DemoApp.launch("voice-1-entry")
        let wave = app.buttons["voice.start"].firstMatch
        XCTAssertTrue(wave.waitForExistence(timeout: 10), "nothing offers to talk")
        wave.tap()
        expect("voice.status.listening", in: app)
        expect("voice.note.betterComing", in: app)
        XCTAssertFalse(element("chat.input", in: app).exists, "the text field stayed under the call")
        attachScreenshot("voice-phone-first", app: app)
        expect("voice.note.better", in: app)
        checkTouchSizes(["voice.type", "voice.mute", "voice.end"], in: app)
        attachScreenshot("voice-listening", app: app)

        let mute = app.buttons["voice.mute"].firstMatch
        mute.tap()
        expect("voice.status.muted", in: app)
        XCTAssertEqual(mute.label, SourceText.zh(module, "voice.unmute"))
        attachScreenshot("voice-muted", app: app)
        mute.tap()
        expect("voice.status.listening", in: app)

        app.buttons["voice.type"].firstMatch.tap()
        let field = element("chat.input", in: app)
        XCTAssertTrue(field.waitForExistence(timeout: 5), "typing during a call shows no text field")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "typing during a call did not bring up the keyboard")
        XCTAssertFalse(app.buttons["chat.microphone"].exists, "dictation is offered while the call has the microphone")
        XCTAssertEqual(wave.label, SourceText.zh(module, "voice.back"))
        attachScreenshot("voice-typing", app: app)
        wave.tap()
        expect("voice.status.listening", in: app)

        app.buttons["voice.end"].firstMatch.tap()
        XCTAssertTrue(app.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 5), "ending the call did not bring the input bar back")
        XCTAssertFalse(status(in: app).exists, "the call bar stayed after ending the call")
        XCTAssertEqual(wave.label, SourceText.zh(module, "voice.start"))
    }

    func testCuttingInShowsWhereTheAnswerStoppedAndAnUninterruptedChatDoesNot() {
        let app = DemoApp.launch("voice-3-cut")
        let cut = element("voice.cut", in: app)
        XCTAssertTrue(cut.waitForExistence(timeout: 10), "nothing says where the answer stopped")
        let owner = labelled("等一下，是周日", in: app)
        XCTAssertTrue(owner.waitForExistence(timeout: 5), "what was said while cutting in is not shown")
        attachScreenshot("voice-cut", app: app)
        XCTAssertGreaterThan(owner.frame.minY, cut.frame.minY, "what was said after the cut is above it")
        app.terminate()

        let calm = DemoApp.launch("voice-4-working")
        expect("voice.status.working", in: calm)
        attachScreenshot("voice-working", app: calm)
        XCTAssertFalse(element("voice.cut", in: calm).exists, "an answer nobody cut says it stopped")
    }

    func testSomeoneElsesWordsAreOneSmallLineAndClaimingThemTakesItAway() {
        let app = DemoApp.launch("voice-10-someone-else")
        let mine = app.buttons["voice.ignored.mine"].firstMatch
        XCTAssertTrue(mine.waitForExistence(timeout: 10), "nothing says that someone else's words were ignored")
        XCTAssertTrue(element("voice.ignored", in: app).exists)
        XCTAssertFalse(labelled("改成周日吧", in: app).exists, "someone else's words are shown as the owner's")
        attachScreenshot("voice-someone-else", app: app)
        mine.tap()
        XCTAssertTrue(mine.waitForNonExistence(timeout: 5), "the line stayed after the owner claimed the words")
        app.terminate()

        let calm = DemoApp.launch("voice-3-cut")
        XCTAssertTrue(labelled("等一下，是周日", in: calm).waitForExistence(timeout: 10))
        XCTAssertFalse(element("voice.ignored", in: calm).exists, "the owner's own words are called someone else's")
    }

    func testWithoutTheBetterVoiceTheCallGoesOnAndSaysWhichVoiceItUsesAndNeverSaysConnecting() {
        let app = DemoApp.launch("voice-9-phone-only")
        expect("voice.status.listening", in: app)
        expect("voice.note.phone", in: app)
        XCTAssertFalse(status(in: app).label.contains(SourceText.zh(module, "voice.status.connecting")), "a call without the better voice claims to be connecting")
        attachScreenshot("voice-phone-only", app: app)

        let better = DemoApp.launch("voice-4-working")
        expect("voice.status.working", in: better)
        XCTAssertFalse(status(in: better).label.contains(SourceText.zh(module, "voice.note.phone")), "the better voice is called the phone's voice")
    }

    func testTheCallSaysItIsConnectingWaitingForAnOKOrTryingAgain() {
        for (scene, words) in [("voice-2-connecting", "voice.status.connecting"), ("voice-5-asking", "voice.status.asking"), ("voice-6-reconnecting", "voice.status.reconnecting")] {
            let app = DemoApp.launch(scene)
            expect(words, in: app)
            XCTAssertEqual(element("chat.connection", in: app).exists, scene == "voice-6-reconnecting", "\(scene) is wrong about the connection")
            attachScreenshot(scene, app: app)
            app.terminate()
        }
    }

    func testRunningOutOfVoiceTimeSaysSoOnceAndTypingStillWorks() {
        let app = DemoApp.launch("voice-8-used-up")
        let title = labelled(SourceText.zh(module, "voice.usedUp.title"), in: app)
        XCTAssertTrue(title.waitForExistence(timeout: 10), "running out of voice time says nothing")
        attachScreenshot("voice-used-up", app: app)
        app.buttons["voice.usedUp.ok"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !title.exists }, "the notice did not close")
        XCTAssertTrue(app.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 5), "typing and dictation are gone")
        XCTAssertFalse(status(in: app).exists, "a call that has no time left stays open")
    }

    func testTheLockScreenCardShowsHowLongTheCallIsAndCanMuteAndEndIt() {
        let app = DemoApp.launch("voice-7-lock-screen")
        XCTAssertTrue(labelled("4:12", in: app).waitForExistence(timeout: 10), "the card does not say how long the call has been")
        checkTouchSizes(["voice.card.mute", "voice.card.end"], in: app)
        attachScreenshot("voice-lock-screen", app: app)
    }

    func testAtTheLargestTextSizeTheCallWordsSitAboveTheButtonsAndNothingIsCutOff() {
        let app = DemoApp.launch("voice-4-working", textSize: DemoApp.largestText)
        expect("voice.status.working", in: app)
        attachScreenshot("voice-largest-text", app: app)
        let window = app.windows.firstMatch.frame
        for id in ["voice.type", "voice.mute", "voice.end"] {
            let button = app.buttons[id].firstMatch
            XCTAssertGreaterThanOrEqual(button.frame.minY, status(in: app).frame.maxY - 1, "\(id) squeezes the words")
            XCTAssertTrue(window.contains(button.frame), "\(id) is off the screen at \(button.frame)")
        }
    }

    private func status(in app: XCUIApplication) -> XCUIElement { element("voice.status", in: app) }

    private func expect(_ key: String, in app: XCUIApplication, line: UInt = #line) {
        let words = SourceText.zh(module, key)
        let status = status(in: app)
        XCTAssertTrue(app.waitFor(10) { status.exists && status.label.contains(words) }, "the call says \(status.exists ? status.label : "nothing") instead of \(words)", line: line)
    }

    private func checkTouchSizes(_ ids: [String], in app: XCUIApplication) {
        for id in ids {
            let button = app.buttons[id].firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 5), "there is no \(id) button")
            XCTAssertTrue(button.isHittable, "\(id) cannot be touched")
            XCTAssertGreaterThanOrEqual(min(button.frame.width, button.frame.height), touch - slack, "\(id) can only be touched within \(button.frame.size)")
        }
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)[id].firstMatch
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
}
