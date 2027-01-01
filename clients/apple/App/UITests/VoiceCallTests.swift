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
        let himawari = puck(in: app)
        XCTAssertTrue(himawari.waitForExistence(timeout: 5), "Himawari is not at the top before the call")
        let place = himawari.frame
        wave.tap()
        expect("voice.status.listening", in: app)
        XCTAssertFalse(element("chat.input", in: app).exists, "the text field stayed under the call")
        checkTouchSizes(["voice.type", "voice.mute", "voice.end"], in: app)
        XCTAssertTrue(element("chat.avatar.listening", in: app).waitForExistence(timeout: 5), "Himawari does not listen with its face")
        checkStays(at: place, in: app, during: "the call")
        XCTAssertGreaterThanOrEqual(status(in: app).frame.minX, app.buttons["voice.type"].firstMatch.frame.maxX - slack, "the call bar says things under its own buttons")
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
        checkStays(at: place, in: app, during: "the end of the call")
        XCTAssertFalse(element("chat.avatar.listening", in: app).exists, "Himawari still listens after the call")
        XCTAssertEqual(wave.label, SourceText.zh(module, "voice.start"))
    }

    func testCuttingInSaysSoOnlyUnderWordsThatStopThere() {
        let app = DemoApp.launch("voice-3-cut")
        let cut = element("voice.cut", in: app)
        XCTAssertTrue(cut.waitForExistence(timeout: 10), "nothing says where the answer stopped")
        let owner = labelled("等一下，是周日", in: app)
        XCTAssertTrue(owner.waitForExistence(timeout: 5), "what was said while cutting in is not shown")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: "voice.cut").count, 1, "an answer shown in full also says that it stopped")
        attachScreenshot("voice-cut", app: app)
        XCTAssertGreaterThan(owner.frame.minY, cut.frame.minY, "what was said after the cut is above it")
        app.terminate()

        let calm = DemoApp.launch("voice-4-working")
        expect("写大阪两天的行程", in: calm)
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

    func testBeingToldToLeaveHangsUpWithoutEverSayingItIsAtWork() {
        let app = DemoApp.launch("voice-9-told-to-leave")
        XCTAssertTrue(labelled("没事了，你退下吧", in: app).waitForExistence(timeout: 10), "what was said is not shown")
        let atWork = [SourceText.zh(module, "voice.status.working"), "在办", "在准备"].map { labelled($0, in: app) }
        XCTAssertTrue(app.waitFor(10) {
            XCTAssertFalse(atWork.contains(where: \.exists), "being told to leave was taken for something to do")
            return !self.status(in: app).exists
        }, "the call goes on after Himawari was told to leave")
        XCTAssertTrue(app.buttons["chat.microphone"].firstMatch.waitForExistence(timeout: 5), "the input bar did not come back")
        XCTAssertTrue(puck(in: app).waitForExistence(timeout: 5), "Himawari is not at the top")
        attachScreenshot("voice-told-to-leave", app: app)
    }

    func testAQuestionIsThoughtAboutAndNotCalledWork() {
        let app = DemoApp.launch("voice-8-thinking")
        expect(SourceText.zh(module, "voice.status.thinking"), in: app)
        XCTAssertFalse(status(in: app).label.contains("在办"), "thinking about an answer is called work")
        XCTAssertTrue(element("chat.avatar.thinking", in: app).exists, "Himawari does not think with its face")
        attachScreenshot("voice-thinking", app: app)
    }

    func testALongCallKeepsTheLatestWordsAboveTheBarWhileItLooksSomethingUp() {
        let app = DemoApp.launch("voice-11-long-call")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 20) { self.status(in: app).label.contains("特急") }, "the call never says what it is looking up")
        let last = labelled("十点开门", in: app)
        XCTAssertTrue(last.waitForExistence(timeout: 5), "the latest answer is not on the screen")
        XCTAssertLessThanOrEqual(last.frame.maxY, app.buttons["voice.type"].firstMatch.frame.minY + slack, "the call bar covers the latest words")
        attachScreenshot("voice-long-call", app: app)
    }

    func testShowingTheCameraOpensAWindowThatGrowsShrinksAndClosesWithOneTap() {
        let app = DemoApp.launch("voice-12-camera")
        let sight = app.buttons["voice.sight"].firstMatch
        XCTAssertTrue(sight.waitForExistence(timeout: 10), "a call that can see offers no camera")
        XCTAssertEqual(sight.label, SourceText.zh(module, "voice.sight.open"))
        checkTouchSizes(["voice.type", "voice.sight", "voice.mute", "voice.end"], in: app)
        let picture = element("voice.sight.picture", in: app)
        XCTAssertFalse(picture.exists, "the camera opened by itself")
        let place = puck(in: app).frame
        attachScreenshot("voice-camera-offered", app: app)

        sight.tap()
        XCTAssertTrue(picture.waitForExistence(timeout: 5), "one tap did not show what the camera sees")
        expect("voice.status.looking", in: app)
        XCTAssertEqual(sight.label, SourceText.zh(module, "voice.sight.close"))
        checkTouchSizes(["voice.sight.light", "voice.sight.size"], in: app)
        let said = labelled("水龙头漏水", in: app)
        XCTAssertTrue(said.waitForExistence(timeout: 5), "the words are gone while the camera is open")
        XCTAssertGreaterThanOrEqual(said.frame.minY, picture.frame.maxY - slack, "the camera window covers the latest words")
        let reminder = element("voice.sight.passwords", in: app)
        XCTAssertTrue(reminder.waitForExistence(timeout: 5), "the first look says nothing about written passwords")
        XCTAssertTrue(picture.frame.insetBy(dx: -slack, dy: -slack).contains(reminder.frame), "the reminder is outside the picture")
        XCTAssertFalse(reminder.frame.intersects(app.buttons["voice.sight.size"].firstMatch.frame), "the reminder lies under the buttons")
        let atWork = puck(in: app).frame
        XCTAssertLessThan(atWork.height, place.height, "Himawari takes as much room as before beside the picture")
        XCTAssertGreaterThanOrEqual(picture.frame.minY, atWork.maxY - slack, "the camera window covers Himawari")
        XCTAssertLessThan(picture.frame.minY, place.maxY, "the picture did not move up into the room Himawari gave")
        attachScreenshot("voice-camera-open", app: app)
        XCTAssertTrue(reminder.waitForNonExistence(timeout: 30), "the reminder stays in the picture")
        attachScreenshot("voice-camera-after-the-reminder", app: app)

        let small = picture.frame.height
        app.buttons["voice.sight.size"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { picture.frame.height > small * 1.5 }, "the picture did not grow")
        XCTAssertTrue(sight.isHittable, "the enlarged picture covers the button that stops it")
        checkTouchSizes(["voice.sight.light", "voice.sight.size"], in: app)
        attachScreenshot("voice-camera-large", app: app)
        app.buttons["voice.sight.size"].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { abs(picture.frame.height - small) <= 1 }, "the picture did not shrink back")

        app.buttons["voice.type"].firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { picture.exists && picture.frame.height < small }, "typing hides the camera or leaves no room")
        XCTAssertFalse(picture.frame.intersects(puck(in: app).frame), "the small picture covers Himawari")
        XCTAssertGreaterThanOrEqual(said.frame.minY, picture.frame.maxY - slack, "the small picture covers the latest words")
        attachScreenshot("voice-camera-typing", app: app)
        app.buttons["voice.sight.size"].firstMatch.tap()
        XCTAssertTrue(sight.waitForExistence(timeout: 5), "tapping the small picture did not go back to the call")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { abs(picture.frame.height - small) <= 1 }, "going back to the call did not bring the window back")

        sight.tap()
        XCTAssertTrue(picture.waitForNonExistence(timeout: 5), "one more tap did not close the camera")
        expect("voice.status.listening", in: app)
    }

    func testShowingThePhoneScreenIsChosenFromTheSameButtonAndNeedsNoWindow() {
        let app = DemoApp.launch("voice-13-screen")
        let sight = app.buttons["voice.sight"].firstMatch
        XCTAssertTrue(sight.waitForExistence(timeout: 10), "a call that can see offers nothing to show")
        checkTouchSizes(["voice.type", "voice.sight", "voice.mute", "voice.end"], in: app)
        sight.tap()
        let screen = app.buttons[SourceText.zh(module, "voice.sight.screen")].firstMatch
        XCTAssertTrue(screen.waitForExistence(timeout: 5), "the phone screen is not offered")
        XCTAssertTrue(app.buttons[SourceText.zh(module, "voice.sight.camera")].firstMatch.exists, "the camera is not offered")
        attachScreenshot("voice-screen-offered", app: app)
        screen.tap()
        expect("voice.status.looking", in: app)
        XCTAssertFalse(element("voice.sight.picture", in: app).exists, "sharing the screen opened the camera window")
        XCTAssertEqual(sight.label, SourceText.zh(module, "voice.sight.close"))
        attachScreenshot("voice-screen-shared", app: app)
        sight.tap()
        expect("voice.status.listening", in: app)
        XCTAssertEqual(sight.label, SourceText.zh(module, "voice.sight.open"))
    }

    func testACallThatCannotSeeOffersNoCamera() {
        let app = DemoApp.launch("voice-4-working")
        expect("写大阪两天的行程", in: app)
        XCTAssertFalse(app.buttons["voice.sight"].exists, "a call whose server cannot see offers the camera")
        attachScreenshot("voice-no-camera", app: app)
    }

    func testTheCallSaysItIsConnectingWaitingForAnOKOrTryingAgain() {
        for (scene, words) in [("voice-2-connecting", "voice.status.connecting"), ("voice-5-asking", "voice.status.asking"), ("voice-6-reconnecting", "voice.status.reconnecting")] {
            let app = DemoApp.launch(scene)
            expect(words, in: app)
            XCTAssertFalse(element("chat.connection", in: app).exists, "\(scene) says what the call bar says a second time")
            attachScreenshot(scene, app: app)
            if scene == "voice-6-reconnecting" {
                app.buttons["voice.type"].firstMatch.tap()
                XCTAssertTrue(element("chat.connection", in: app).waitForExistence(timeout: 5), "with the call bar away, nothing says the call is trying again")
            }
            app.terminate()
        }
    }

    func testTheLockScreenCardShowsHowLongTheCallIsAndCanMuteAndEndIt() {
        let app = DemoApp.launch("voice-7-lock-screen")
        XCTAssertTrue(labelled("4:12", in: app).waitForExistence(timeout: 10), "the card does not say how long the call has been")
        checkTouchSizes(["voice.card.mute", "voice.card.end", "voice.card.stopShowing", "voice.card.screen.end"], in: app)
        attachScreenshot("voice-lock-screen", app: app)
    }

    func testAtTheLargestTextSizeTheCallWordsSitAboveTheButtonsAndNothingIsCutOff() {
        let app = DemoApp.launch("voice-4-working", textSize: DemoApp.largestText)
        expect("写大阪两天的行程", in: app)
        attachScreenshot("voice-largest-text", app: app)
        let window = app.windows.firstMatch.frame
        for id in ["voice.type", "voice.mute", "voice.end"] {
            let button = app.buttons[id].firstMatch
            XCTAssertGreaterThanOrEqual(button.frame.minY, status(in: app).frame.maxY - 1, "\(id) squeezes the words")
            XCTAssertTrue(window.contains(button.frame), "\(id) is off the screen at \(button.frame)")
        }
    }

    private func status(in app: XCUIApplication) -> XCUIElement { element("voice.status", in: app) }

    private func checkStays(at place: CGRect, in app: XCUIApplication, during moment: String, line: UInt = #line) {
        let frame = puck(in: app).frame
        XCTAssertEqual(frame.midX, place.midX, accuracy: 1, "Himawari moved sideways during \(moment)", line: line)
        XCTAssertEqual(frame.midY, place.midY, accuracy: 1, "Himawari moved up or down during \(moment)", line: line)
        XCTAssertEqual(frame.width, place.width, accuracy: 1, "Himawari changed size during \(moment)", line: line)
    }

    private func puck(in app: XCUIApplication) -> XCUIElement { named("chat.avatar.", in: app) }

    private func named(_ start: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", start)).firstMatch
    }

    private func expect(_ key: String, in app: XCUIApplication, line: UInt = #line) {
        let words = key.hasPrefix("voice.") ? SourceText.zh(module, key) : key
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
