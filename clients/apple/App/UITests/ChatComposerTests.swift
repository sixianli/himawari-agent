import UIKit
import XCTest

@MainActor
final class ChatComposerTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTypingBringsUpTheSendButton() {
        let app = DemoApp.launch("04-chat")
        let field = input(in: app)
        let send = sendButton(in: app)
        XCTAssertFalse(send.exists, "the send button showed with nothing typed")
        field.tap()
        field.typeText("   ")
        XCTAssertFalse(send.waitForExistence(timeout: 1), "the send button showed for spaces only")
        field.typeText("几点出门")
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        XCTAssertTrue(send.isHittable, "the send button is covered")
    }

    func testTypingAndOpeningTheAttachSheetNeverRebuildTheMessageList() {
        let app = DemoApp.launch("next-2-chat-attach", arguments: ["-himawari.chat.builds", "1"])
        let title = app.navigationBars[SourceText.zh("HimawariChat", "attach.title")]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "the attach sheet did not open")
        title.buttons[SourceText.zh("HimawariChat", "common.close")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the close button did not close the attach sheet")
        let field = input(in: app)
        field.tap()
        let before = settledBuilds(in: app)
        XCTAssertFalse(before.hasPrefix("rows=0"), "the chat never counted how often it built its messages, so this test proves nothing: \(before)")
        field.typeText("几点出门去车站")
        XCTAssertTrue(sendButton(in: app).waitForExistence(timeout: 5), "typing did not bring up the send button")
        let typed = settledBuilds(in: app)
        XCTAssertEqual(typed, before, "typing rebuilt the list of messages")
        app.buttons[SourceText.zh("HimawariChat", "attach.add")].firstMatch.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5), "the attach sheet did not open again")
        title.buttons[SourceText.zh("HimawariChat", "common.close")].firstMatch.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !title.exists }, "the close button did not close the attach sheet")
        XCTAssertEqual(rowsBuilt(settledBuilds(in: app)), rowsBuilt(before), "opening and closing the attach sheet rebuilt the messages behind it")
    }

    private func settledBuilds(in app: XCUIApplication) -> String {
        let probe = app.descendants(matching: .any)["chat.transcript.builds"].firstMatch
        XCTAssertTrue(probe.waitForExistence(timeout: 10), "the chat does not report how often it builds its messages")
        var last = ""
        var unchangedSince = Date()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 10) {
            let now = (probe.value as? String) ?? ""
            if now != last {
                last = now
                unchangedSince = Date()
            }
            return Date().timeIntervalSince(unchangedSince) > 1
        }, "the chat keeps rebuilding its messages with nothing happening: \(last)")
        return last
    }

    private func rowsBuilt(_ builds: String) -> Substring? {
        builds.split(separator: " ").first
    }

    func testLongPressingTheEmptyInputOffersPaste() {
        let copied = "周五 9:30 的新干线，12:03 到"
        UIPasteboard.general.string = copied
        let app = DemoApp.launch("04-chat")
        let field = input(in: app)
        let paste = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["粘贴", "Paste"])).firstMatch
        XCTAssertTrue(DemoApp.longPress(field, for: 1.2, until: paste), "long-pressing the empty chat input did not offer Paste")
        paste.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { (field.value as? String) == copied }, "Paste did not put the copied text into the chat input")
        XCTAssertTrue(app.buttons["chat.send"].firstMatch.waitForExistence(timeout: 5), "the send button did not show after pasting")
    }

    func testJumpingToTheLatestShowsTheWholeLastMessageAboveTheInputBar() {
        let app = DemoApp.launch("motion-scroll-under-glass")
        let jump = app.buttons["chat.jumpLatest"].firstMatch
        if !DemoApp.waitUntil(timeout: 12, { jump.isHittable }) {
            for _ in 0..<4 where !jump.isHittable { app.swipeDown() }
        }
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { jump.isHittable }, "scrolling up the long chat did not bring up the jump-to-latest button")
        Thread.sleep(forTimeInterval: 1)
        jump.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !jump.isHittable }, "the jump-to-latest button stayed after tapping it")
        let field = input(in: app)
        let answers = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门"))
        let lastBottom = answers.allElementsBoundByIndex.filter(\.exists).map(\.frame.maxY).max() ?? 0
        XCTAssertGreaterThan(lastBottom, 0, "the last answer is not on screen after jumping to the latest")
        XCTAssertLessThanOrEqual(lastBottom, field.frame.minY, "the end of the last answer is still behind the input bar after jumping to the latest")
    }

    func testMessagesScrolledUnderTheTopStillShowBesideHimawari() {
        let app = DemoApp.launch("motion-scroll-under-glass")
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", ["Himawari", SourceText.zh("HimawariChat", "chat.herPage")])).firstMatch
        XCTAssertTrue(puck.waitForExistence(timeout: 10), "the Himawari mark at the top of the chat is not on screen")
        let first = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "周五去大阪见田中")).firstMatch
        XCTAssertTrue(DemoApp.waitUntil(timeout: 15) { first.exists && first.isHittable }, "the long chat did not scroll back to its first message")
        Thread.sleep(forTimeInterval: 1)
        let window = app.windows.firstMatch
        var mostInk = [0.0, 0.0]
        var mostInkUnderStatusBar = 0.0
        for distance in [170.0, 110.0, 230.0, 65.0, 140.0, 95.0, 200.0, 45.0] where mostInk.contains(where: { $0 <= 0.01 }) || mostInkUnderStatusBar <= 0.01 {
            let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -distance)))
            Thread.sleep(forTimeInterval: 1.5)
            guard let image = window.screenshot().image.cgImage else { return XCTFail("could not take a screenshot of the chat") }
            let frame = window.frame
            let mark = puck.frame
            let lowerHalf = mark.midY...mark.maxY
            let clear = mark.width / 2
            let sides = [(frame.minX + 12)...(mark.minX - clear), (mark.maxX + clear)...(frame.maxX - 12)]
            mostInk = zip(mostInk, sides).map { max($0, InkSample.share(of: image, in: frame, rows: lowerHalf, columns: [$1])) }
            let underStatusBar = (frame.minY + (mark.minY - frame.minY) * 0.8)...mark.minY
            mostInkUnderStatusBar = max(mostInkUnderStatusBar, InkSample.share(of: image, in: frame, rows: underStatusBar, columns: sides, darkerThan: InkSample.fadedText))
        }
        attachScreenshot("chat-top-after-scrolling", app: app)
        for (side, ink) in zip(["left", "right"], mostInk) {
            XCTAssertGreaterThan(ink, 0.01, "message text scrolled to the top is hidden on the \(side) of the Himawari mark, as if an opaque bar covered the top: \(ink) ink at eight resting places")
        }
        XCTAssertGreaterThan(mostInkUnderStatusBar, 0.01, "the strip under the status bar is a solid band that hides scrolled messages instead of fading them: \(mostInkUnderStatusBar) ink at eight resting places")
    }

    func testNothingStandsAtTheTopButHimawariWhileWorkGoesOn() {
        let app = DemoApp.launch("next-8-background-reading-back", appearance: "light")
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar.")).firstMatch
        XCTAssertTrue(puck.waitForExistence(timeout: 10), "the chat does not show Himawari")
        XCTAssertTrue(app.buttons["chat.tasks"].firstMatch.exists, "the chat has no tasks button")
        let window = app.windows.firstMatch
        let start = window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
        Thread.sleep(forTimeInterval: 3)
        var besideHimawari = 0.0
        var underHimawari = 0.0
        for distance in [170.0, 110.0, 65.0, 95.0, 45.0] {
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -distance)))
            Thread.sleep(forTimeInterval: 1.5)
            guard let image = window.screenshot().image.cgImage else { return XCTFail("could not take a screenshot of the chat") }
            let frame = window.frame
            let mark = puck.frame
            let ink = { (rows: ClosedRange<CGFloat>, columns: ClosedRange<CGFloat>) in InkSample.share(of: image, in: frame, rows: rows, columns: [columns]) }
            let left = frame.minX + 12
            besideHimawari = max(besideHimawari, ink(mark.midY...mark.maxY, left...(mark.minX - mark.width / 2)))
            underHimawari = max(underHimawari, ink((mark.maxY + 14)...(mark.maxY + 40), left...(frame.maxX - 12)))
            for button in app.buttons.allElementsBoundByIndex where button.isHittable && button.identifier != puck.identifier {
                XCTAssertFalse(button.frame.maxY < mark.maxY, "\(button.identifier) \(button.label) stands at the top beside Himawari")
            }
        }
        attachScreenshot("chat-top-with-background-work", app: app)
        XCTAssertGreaterThan(besideHimawari, 0.01, "the words beside Himawari are hidden while something is going on in the background")
        XCTAssertGreaterThan(underHimawari, 0.01, "the words right under Himawari are hidden")
    }

    func testHimawariIsLargeAtTheLatestMessageAndMakesRoomForWordsWhileReadingBack() {
        checkNothingReadsUnderWhatFloats(textSize: nil, large: 87, small: 52, shots: "mixed-words")
    }

    func testNoWordsShowRightBesideHimawariOrTheJumpButtonAtTheLargestTextSize() {
        checkNothingReadsUnderWhatFloats(textSize: DemoApp.largestText, large: 130, small: 78, shots: "mixed-words-largest")
    }

    private func checkNothingReadsUnderWhatFloats(textSize: String?, large: CGFloat, small: CGFloat, shots: String) {
        let app = DemoApp.launch("next-22-chat-mixed-words", appearance: "light", textSize: textSize)
        let puck = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.avatar.")).firstMatch
        let transcript = app.collectionViews["chat.transcript"]
        XCTAssertTrue(puck.waitForExistence(timeout: 10) && transcript.waitForExistence(timeout: 10), "the chat is not on screen")
        XCTAssertEqual(puck.frame.width, large, accuracy: 1, "an idle Himawari at the latest message takes \(puck.frame.width) points")
        attachScreenshot("\(shots)-latest", app: app)
        let jump = app.buttons["chat.jumpLatest"].firstMatch
        let start = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
        var checkedJump = 0
        for (step, distance) in [260.0, 330, 310, 290, 170].enumerated() {
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: distance)))
            Thread.sleep(forTimeInterval: 1.5)
            attachScreenshot("\(shots)-back-\(step)", app: app)
            XCTAssertEqual(puck.frame.width, small, accuracy: 1, "Himawari takes \(puck.frame.width) points over what is being read after \(step + 1) drags")
            XCTAssertLessThan(inkTouching(puck.frame, in: app), 0.01, "words run up against Himawari after \(step + 1) drags")
            guard jump.isHittable else { continue }
            checkedJump += 1
            XCTAssertEqual(jump.frame.midX, app.windows.firstMatch.frame.midX, accuracy: 1, "the jump button is not in the middle")
            XCTAssertEqual(jump.frame.width, 44, accuracy: 1)
            XCTAssertLessThan(inkTouching(jump.frame, in: app), 0.01, "words run up against the jump button after \(step + 1) drags")
        }
        XCTAssertGreaterThan(checkedJump, 1, "the jump button hardly ever showed, so nothing was checked around it")
        jump.tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { abs(puck.frame.width - large) < 1 }, "back at the latest message Himawari takes \(puck.frame.width) points")
        attachScreenshot("\(shots)-back-at-the-latest", app: app)
    }

    private func inkTouching(_ circle: CGRect, in app: XCUIApplication) -> Double {
        let window = app.windows.firstMatch
        guard let image = window.screenshot().image.cgImage else { return .nan }
        let sides = [(circle.minX - 4)...(circle.minX - 1), (circle.maxX + 1)...(circle.maxX + 4)]
        return InkSample.share(of: image, in: window.frame, rows: (circle.midY - 6)...(circle.midY + 6), columns: sides)
    }

    func testADemoSceneAskedForTheDarkLookIsDrawnDarkWhateverTheSavedAppearance() {
        let light = DemoApp.launch("04-chat", appearance: "light")
        Thread.sleep(forTimeInterval: 1)
        let lightBrightness = DemoApp.brightness(of: light)
        light.terminate()
        let dark = DemoApp.launch("04-chat", appearance: "dark")
        Thread.sleep(forTimeInterval: 1)
        let darkBrightness = DemoApp.brightness(of: dark)
        XCTAssertGreaterThan(lightBrightness, 0.5, "the light chat scene is not light: \(lightBrightness)")
        XCTAssertLessThan(darkBrightness, 0.5, "I-121: a demo scene launched with -HimawariDemoAppearance dark is drawn light (\(darkBrightness)), so the nightly dark contrast audit looks at the light app")
    }

    func testDismissingTheMessageMenuLeavesTheBubbleWhereItWas() {
        let app = DemoApp.launch("04-chat")
        let answer = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "8:50 出门")).firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10), "the answer text is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { answer.isHittable }, "the answer text cannot be touched")
        let before = answer.frame
        let copy = app.buttons[SourceText.zh("HimawariChat", "chat.menu.copy")].firstMatch
        XCTAssertTrue(DemoApp.longPress(answer, for: 1.5, until: copy), "long-pressing the answer did not open its menu")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap()
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !copy.exists }, "tapping outside did not close the message menu")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 3) { answer.frame == before }, "the answer did not settle back where it was after the menu closed: \(before) became \(answer.frame)")
    }

    func testTheAvatarAtTheTopShowsWhatHimawariIsDoing() {
        let idle = DemoApp.launch("04-chat")
        XCTAssertTrue(avatar("idle", in: idle).waitForExistence(timeout: 10), "the quiet chat does not show the idle avatar")
        XCTAssertFalse(avatar("working.pollen.run", in: idle).exists, "the quiet chat shows the avatar at work")
        idle.terminate()
        let working = DemoApp.launch("16-chat-states-5-answering")
        XCTAssertTrue(avatar("working.pollen.run", in: working).waitForExistence(timeout: 10), "the chat that is looking up a route does not show the avatar at work")
        working.terminate()
        let offline = DemoApp.launch("16-chat-states-4-offline")
        XCTAssertTrue(avatar("offline", in: offline).waitForExistence(timeout: 10), "the chat without a connection does not show the sleeping avatar")
        XCTAssertFalse(avatar("idle", in: offline).exists, "the chat without a connection shows the idle avatar")
    }

    func testTheBeeAtTheTopFetchesWhatTheStepWorksOn() {
        let web = DemoApp.launch("motion-bee-web")
        XCTAssertTrue(avatar("working.globe.find", in: web).waitForExistence(timeout: 10), "searching the web does not send the bee for the globe")
        XCTAssertFalse(avatar("working.letter.read", in: web).exists, "searching the web sends the bee for a letter")
        web.terminate()
        let mail = DemoApp.launch("motion-bee-mail")
        XCTAssertTrue(avatar("working.letter.read", in: mail).waitForExistence(timeout: 10), "reading mail does not send the bee for a letter")
        mail.terminate()
        let file = DemoApp.launch("motion-bee-file")
        XCTAssertTrue(avatar("working.paper.edit", in: file).waitForExistence(timeout: 10), "editing a file does not send the bee for the paper")
        XCTAssertFalse(avatar("working.globe.find", in: file).exists, "editing a file sends the bee for the globe")
        file.terminate()
    }

    func testTheStillAvatarIsDrawnAndNeverLeavesTheCircleEmpty() {
        var emptyOpenings: [String] = []
        for opening in 1 ... 3 {
            let app = DemoApp.launch("16-chat-states-5-answering", appearance: opening.isMultiple(of: 2) ? "dark" : "light")
            let still = avatar("working.pollen.run", in: app)
            XCTAssertTrue(still.waitForExistence(timeout: 10), "the answering chat shows no avatar")
            if opening == 1 {
                XCTAssertLessThan(sunflowerShare(of: input(in: app)), 0.01, "the empty input bar counts as a sunflower, so this test would pass without one")
            }
            if !DemoApp.waitUntil(timeout: 8, { sunflowerShare(of: still) > 0.15 }) {
                emptyOpenings.append("\(opening)")
                attachScreenshot("avatar-empty-\(opening)", app: app)
            }
            app.terminate()
        }
        XCTAssertEqual(emptyOpenings, [], "openings that left the circle at the top empty for 8 seconds")
    }

    private func sunflowerShare(of element: XCUIElement) -> Double {
        let side = 40
        var bytes = [UInt8](repeating: 0, count: side * side * 4)
        guard let image = element.screenshot().image.cgImage else { return 0 }
        let isRead = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        guard isRead else { return 0 }
        let golden = (0 ..< side * side).count { pixel in
            let red = Int(bytes[pixel * 4])
            let blue = Int(bytes[pixel * 4 + 2])
            return red > 170 && red - blue > 90
        }
        return Double(golden) / Double(side * side)
    }

    func testTheAvatarFollowsEachStepThenNodsAtAStopAndRests() {
        let app = DemoApp.launch("motion-bee-round")
        for (doing, meaning) in [
            ("working.globe.find", "searching the web"),
            ("working.letter.read", "reading mail"),
            ("working.paper.edit", "editing a file"),
            ("working.pollen.run", "a step this version of the app does not know"),
            ("stopped", "being told to stop"),
            ("idle", "having stopped a few seconds ago"),
        ] {
            XCTAssertTrue(avatar(doing, in: app).waitForExistence(timeout: 60), "\(meaning) does not show \(doing)")
            attachScreenshot("avatar-\(doing)", app: app)
        }
    }

    func testTheChatAvatarGrowsWithTheTextSizeAndStopsShortOfCrowdingTheChat() {
        let usual = DemoApp.launch("04-chat")
        let usualAvatar = avatar("idle", in: usual)
        XCTAssertTrue(usualAvatar.waitForExistence(timeout: 10), "the quiet chat does not show the idle avatar")
        let usualSide = usualAvatar.frame.width
        usual.terminate()
        let largest = DemoApp.launch("04-chat", textSize: DemoApp.largestText)
        let largestAvatar = avatar("idle", in: largest)
        XCTAssertTrue(largestAvatar.waitForExistence(timeout: 10), "the quiet chat at the largest text size does not show the idle avatar")
        let largestSide = largestAvatar.frame.width
        XCTAssertGreaterThan(largestSide, usualSide + 1, "the avatar stays \(usualSide) points at the largest text size, so Dynamic Type does not reach it")
        XCTAssertLessThanOrEqual(largestSide, usualSide * 1.5 + 1, "the avatar grows to \(largestSide) points from \(usualSide) and crowds the chat")
    }

    func testEveryLineOfTheChatGrowsWithTheTextSize() {
        let scenes = [
            "16-chat-states-3-sending",
            "16-chat-states-4-offline",
            "16-chat-states-8-writing-file",
            "16-chat-states-9-result-unconfirmed",
            "16-chat-states-10-failed",
            "16-chat-states-11-preparing",
            "16-chat-states-12-thinking",
            "16-chat-states-13-thinking-about",
            "16-chat-states-14-opening",
            "16-chat-states-15-asking-again",
            "16-chat-states-16-stalled",
            "next-16-chat-held",
            "next-2-chat-table",
            "next-5-chat-rich",
        ]
        for scene in scenes {
            let usual = transcriptLineAreas(DemoApp.launch(scene))
            let largest = transcriptLineAreas(DemoApp.launch(scene, textSize: DemoApp.largestText))
            let both = Set(usual.keys).intersection(largest.keys)
            XCTAssertFalse(both.isEmpty, "\(scene): no chat line shows at both the usual and the largest text size")
            for line in both.sorted() {
                let before = usual[line] ?? 0
                let after = largest[line] ?? 0
                XCTAssertGreaterThan(after, before * 1.5, "\(scene): “\(line)” covers \(before) square points at the usual text size and \(after) at the largest, so it does not follow Dynamic Type")
            }
        }
    }

    private func transcriptLineAreas(_ app: XCUIApplication) -> [String: CGFloat] {
        defer { app.terminate() }
        let transcript = app.collectionViews["chat.transcript"]
        XCTAssertTrue(transcript.waitForExistence(timeout: 10), "the chat shows no transcript")
        var areas: [String: CGFloat] = [:]
        for text in transcript.staticTexts.allElementsBoundByIndex where !text.label.isEmpty {
            let area = text.frame.width * text.frame.height
            if area > 0 { areas[text.label] = max(areas[text.label] ?? 0, area) }
        }
        return areas
    }

    private func avatar(_ mood: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["chat.avatar.\(mood)"]
    }

    func testTheMovingHimawariAtTheTopAddsNothingToTheAccessibilityTree() throws {
        let app = DemoApp.launch("16-chat-states-5-answering")
        let disc = avatar("working.pollen.run", in: app)
        XCTAssertTrue(disc.waitForExistence(timeout: 10), "the chat looking up a route shows no busy Himawari at the top")
        let area = disc.frame
        var inside: [String] = []
        var pending = [try app.snapshot()]
        while let element = pending.popLast() {
            pending.append(contentsOf: element.children)
            if element.elementType == .any, area.intersects(element.frame) {
                inside.append("\(element.frame)")
            }
        }
        XCTAssertTrue(inside.isEmpty, "the 3D Himawari exposes \(inside.count) scene parts to accessibility, so every UI query and VoiceOver walk them: \(inside.prefix(5))")
    }

    func testTheOfflineChatSaysItIsNotConnectedAndTheOnlineChatDoesNot() {
        let notice = SourceText.zh("HimawariChat", "chat.offline")
        let reconnecting = SourceText.zh("HimawariChat", "chat.reconnecting")
        let offline = DemoApp.launch("16-chat-states-4-offline")
        XCTAssertTrue(shows(notice, in: offline), "the chat without a connection does not say \(notice)")
        XCTAssertTrue(labelled(reconnecting, in: offline).waitForExistence(timeout: 10), "the chat without a connection has no \(reconnecting) capsule under the mark")
        offline.terminate()
        let online = DemoApp.launch("04-chat")
        XCTAssertFalse(shows(notice, in: online), "the connected chat says \(notice)")
        XCTAssertFalse(labelled(reconnecting, in: online).exists, "the connected chat shows \(reconnecting)")
    }

    func testAnAnswerCutOffByTheConnectionStopsSayingItIsWorkingAndOneStillConnectedKeepsGoing() {
        let notice = SourceText.zh("HimawariChat", "process.offline")
        let working = "正在查路线"
        let cutOff = DemoApp.launch("16-chat-states-7-answering-offline")
        XCTAssertTrue(labelled(notice, in: cutOff).waitForExistence(timeout: 10), "the answer cut off by the connection does not say \(notice)")
        XCTAssertFalse(labelled(working, in: cutOff).exists, "the answer cut off by the connection still says \(working)")
        cutOff.terminate()
        let connected = DemoApp.launch("16-chat-states-5-answering")
        XCTAssertTrue(labelled(working, in: connected).waitForExistence(timeout: 10), "the connected answer does not say \(working)")
        XCTAssertFalse(labelled(notice, in: connected).exists, "the connected answer says \(notice)")
    }

    func testARoundThatWentWrongSaysSoAndOffersRetryWhileAnAnsweredOneDoesNot() {
        let retry = SourceText.zh("HimawariChat", "process.retry")
        let answering = SourceText.zh("HimawariChat", "process.working")
        let unconfirmed = DemoApp.launch("16-chat-states-9-result-unconfirmed")
        XCTAssertTrue(labelled(SourceText.zh("HimawariChat", "process.unconfirmedWithSteps"), in: unconfirmed).waitForExistence(timeout: 10), "a round whose result is unconfirmed does not say something went wrong")
        XCTAssertFalse(labelled(answering, in: unconfirmed).exists, "a round whose result is unconfirmed still says \(answering)")
        XCTAssertTrue(unconfirmed.buttons[retry].exists, "a round whose result is unconfirmed offers no \(retry)")
        unconfirmed.terminate()
        let failed = DemoApp.launch("16-chat-states-10-failed")
        XCTAssertTrue(labelled(SourceText.zh("HimawariChat", "process.failure.PI_MODEL_UNAVAILABLE"), in: failed).waitForExistence(timeout: 10), "a round that failed before starting does not say why it failed")
        XCTAssertTrue(failed.buttons[retry].exists, "a round that failed before starting offers no \(retry)")
        failed.terminate()
        let answered = DemoApp.launch("04-chat")
        XCTAssertTrue(answered.staticTexts.firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(answered.buttons[retry].exists, "an answered round offers \(retry)")
    }

    func testNothingToSayIsThreeDotsWithoutAWordAndVoiceOverHearsThatItIsAnswering() {
        let answering = SourceText.zh("HimawariChat", "process.working")
        for scene in ["16-chat-states-11-preparing", "16-chat-states-12-thinking"] {
            let app = DemoApp.launch(scene)
            let row = processRow(in: app)
            XCTAssertTrue(row.waitForExistence(timeout: 10), "\(scene) shows no row")
            XCTAssertEqual(row.label, answering, "\(scene) says something though nothing real has happened")
            for word in ["在准备", "在想", "在写回答"] {
                XCTAssertFalse(labelled(word, in: app).exists, "\(scene) still says \(word)")
            }
            XCTAssertTrue(DemoApp.isFingerSized(row.frame.height), "\(scene) is too short to tap")
            attachScreenshot(scene, app: app)
            app.terminate()
        }
    }

    func testTheRowSaysWhatIsBeingThoughtAboutOnceItIsKnown() {
        let app = DemoApp.launch("16-chat-states-13-thinking-about")
        XCTAssertTrue(labelled("在比较周五下午几班去大阪的新干线", in: app).waitForExistence(timeout: 10), "the row does not say what is being thought about")
        attachScreenshot("16-chat-states-13-thinking-about", app: app)
    }

    func testTheOpeningAndTheLastStepStayOnTheRowAndTheOpeningIsInNoBubble() {
        let opening = DemoApp.launch("16-chat-states-14-opening")
        let words = "我先搜一下周五早上的新干线，再给你排时间。"
        let row = processRow(in: opening)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the opening shows no row")
        XCTAssertTrue(row.label.contains(words), "the row does not say the opening: \(row.label)")
        XCTAssertEqual(opening.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).allElementsBoundByIndex.filter { $0.frame.minY > row.frame.maxY || $0.frame.maxY < row.frame.minY }.count, 0, "the opening is also in a bubble")
        attachScreenshot("16-chat-states-14-opening", app: opening)
        opening.terminate()
        let asked = DemoApp.launch("16-chat-states-15-asking-again")
        let kept = processRow(in: asked)
        XCTAssertTrue(kept.waitForExistence(timeout: 10), "the row went away while the model was asked again")
        XCTAssertEqual(kept.label, "查周五早上的新干线", "the row does not keep the last step as it was")
        attachScreenshot("16-chat-states-15-asking-again", app: asked)
    }

    func testAModelThatDoesNotRespondIsSaidAndForHowLong() {
        let app = DemoApp.launch("16-chat-states-16-stalled")
        let row = processRow(in: app)
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the stuck round shows no row")
        XCTAssertTrue(row.label.contains("模型一直没回应，换了一条路再问"), "the row does not say what is stuck: \(row.label)")
        XCTAssertTrue(row.label.contains("0:14"), "the row does not say for how long: \(row.label)")
        attachScreenshot("16-chat-states-16-stalled", app: app)
    }

    private func processRow(in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
    }

    func testAFileBeingWrittenIsACardThatSaysHowMuchAndOpensWhatIsWrittenSoFar() {
        let app = DemoApp.launch("16-chat-states-8-writing-file")
        let card = app.descendants(matching: .any)["chat.file.writing"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the file being written is not a card")
        XCTAssertTrue(card.label.contains("大阪周末行程.html"), "the card does not name the file: \(card.label)")
        XCTAssertTrue(card.label.contains(SourceText.zh("HimawariChat", "process.file.writing")), "the card does not say it is being written: \(card.label)")
        XCTAssertTrue(card.label.contains("已写 13 KB"), "the card does not say how much is written: \(card.label)")
        XCTAssertTrue(card.label.contains("1:23"), "the card does not say how long the round has run: \(card.label)")
        XCTAssertFalse(labelled("写入文件", in: app).exists, "the chat still says the tool's generic name")
        attachScreenshot("file being written", app: app)
        card.tap()
        let written = app.descendants(matching: .any)["chat.file.writing.text"].firstMatch
        XCTAssertTrue(written.waitForExistence(timeout: 5), "tapping the card did not open what is written so far")
        XCTAssertTrue(written.label.contains("大阪城公园早上人少"), "the viewer does not show the latest written text: \(written.label)")
        XCTAssertFalse(written.label.contains("<h2>"), "the viewer shows raw markup: \(written.label)")
        attachScreenshot("what is written so far", app: app)
        app.buttons[SourceText.zh("HimawariChat", "common.close")].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !written.exists }, "the viewer did not close")
    }

    func testARefusedChosenModelSaysThisAnswerUsedTheDefaultAndAWorkingOneSaysNothing() {
        let app = DemoApp.launch("next-19-chat-model-substituted")
        let line = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "你选的 DeepSeek V4 Pro 用不了")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "an answer given by the default model does not say the chosen one was refused")
        XCTAssertTrue(line.label.contains("这次改用 himawari-main 回答"), "the note does not name the model that answered: \(line.label)")
        XCTAssertTrue(app.buttons["chat.model.change"].exists, "the note offers no way to change the model")
        attachScreenshot("answer used the default model", app: app)

        let plain = DemoApp.launch("04-chat")
        XCTAssertTrue(plain.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "大阪")).firstMatch.waitForExistence(timeout: 10), "the plain chat did not open")
        XCTAssertFalse(plain.descendants(matching: .any)["chat.model.substituted"].exists, "an answer from the chosen model shows a substitution note")
    }

    func testARefusedTurnNamesTheProviderAndOpensItsWordsAndAnotherFailureDoesNot() {
        let app = DemoApp.launch("next-19-chat-model-refused")
        let line = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "opencode-go 拒绝使用（常见是套餐到期或没开通）")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "a refused turn does not say which provider refused and why")
        attachScreenshot("refused turn", app: app)
        line.tap()
        let words = app.descendants(matching: .any)["chat.process.providerWords"].firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 10), "tapping the refused turn does not open the provider's words")
        XCTAssertTrue(words.label.contains("subscription for this API key's workspace has ended"), "the page does not quote the provider: \(words.label)")
        XCTAssertTrue(app.descendants(matching: .any)["chat.process.fix"].exists, "the provider's own link is not offered")
        XCTAssertFalse(app.descendants(matching: .any)["chat.process.topUp"].exists, "a refusal that is not about the quota tells the owner to add credit")
        attachScreenshot("provider words", app: app)

        let plain = DemoApp.launch("16-chat-states-10-failed")
        let why = NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariChat", "process.failure.PI_MODEL_UNAVAILABLE"))
        let failed = plain.descendants(matching: .any).matching(why).firstMatch
        XCTAssertTrue(failed.waitForExistence(timeout: 10), "the plain failed turn did not open")
        XCTAssertFalse(plain.buttons.matching(why).firstMatch.exists, "a failure without provider words or steps offers something to open")
        XCTAssertFalse(failed.label.contains("opencode-go"), "a failure without a refusal names a provider: \(failed.label)")
    }

    func testAUsedUpQuotaSaysSoAndWhereToFixItAndThatTheDefaultModelIsOutToo() {
        let app = DemoApp.launch("next-19-chat-model-quota-used-up")
        let line = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "claude-2 说要付费或额度用完，默认模型也用不了")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "a turn refused for a used-up quota does not say so, or hides that the default model is out too")
        attachScreenshot("quota used up", app: app)
        line.tap()
        let topUp = app.descendants(matching: .any)["chat.process.topUp"].firstMatch
        XCTAssertTrue(topUp.waitForExistence(timeout: 10), "the page does not say where to fix it")
        XCTAssertTrue(topUp.label.contains("去 claude-2 那里充值或调高花费上限"), "the page does not name where to add credit: \(topUp.label)")
        XCTAssertFalse(app.descendants(matching: .any)["chat.process.fix"].exists, "a link is offered although the provider gave none")
        attachScreenshot("where to add credit", app: app)
    }

    func testAChangedFileShowsItsChangesOnceOpenedAndTheChatKeepsOnlyTheCard() {
        let app = DemoApp.launch("next-18-chat-file-changes")
        let card = app.buttons["chat.file.garden-3"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the changed file has no card")
        XCTAssertFalse(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", SourceText.zh("HimawariDesign", "fileViewer.changes"))).firstMatch.exists, "the chat still carries a row of changes")
        XCTAssertEqual(app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat.fileNote.")).count, 0, "a round that said what it changed also got a system note")
        attachScreenshot("a changed file in the chat", app: app)
        let more = app.buttons[SourceText.zh("HimawariDesign", "fileViewer.more")].firstMatch
        let changes = app.buttons["fileViewer.changes"].firstMatch
        XCTAssertTrue(DemoApp.tap(card, until: more), "tapping the card did not open the file")
        XCTAssertTrue(DemoApp.tap(more, until: changes), "the opened file offers no way to see what changed")
        attachScreenshot("the menu of a changed file", app: app)
        changes.tap()
        let counts = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "加了 3 行，删了 2 行")).firstMatch
        XCTAssertTrue(counts.waitForExistence(timeout: 10), "the menu did not open this round's changes")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "加上第 5 行：<title>向日葵后院</title>")).firstMatch.exists, "the changes miss the added title line")
        attachScreenshot("what changed in the file", app: app)
        app.terminate()
        let fresh = DemoApp.launch("next-18-chat-file-changes")
        let first = fresh.buttons["chat.file.rules-1"].firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 10), "the first-version file has no card")
        let menu = fresh.buttons[SourceText.zh("HimawariDesign", "fileViewer.more")].firstMatch
        let copyAll = fresh.buttons[SourceText.zh("HimawariDesign", "fileViewer.copyAll")].firstMatch
        XCTAssertTrue(DemoApp.tap(first, until: menu), "tapping the first-version card did not open the file")
        XCTAssertTrue(DemoApp.tap(menu, until: copyAll), "the menu of the file did not open")
        XCTAssertFalse(fresh.buttons["fileViewer.changes"].exists, "a file on its first version offers changes it does not have")
    }

    func testARoundThatChangedAFileAndSaidNothingGetsANoteThatOpensTheChangesAndUndoesIt() {
        let app = DemoApp.launch("next-20-chat-file-note")
        let note = app.descendants(matching: .any)["chat.fileNote.m3"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10), "a round that changed a file and said nothing shows no note")
        XCTAssertEqual(note.label, "顺手改了 sunflower-garden.html", "the line does not say which file changed, or says more than that")
        XCTAssertLessThan(note.frame.height, 60, "the note takes more than one line")
        attachScreenshot("file change note", app: app)
        note.tap()
        let undo = app.buttons["done-action-file-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 10), "the file opened from the note offers no undo")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "加上第 5 行：<title>向日葵后院</title>")).firstMatch.exists, "the file opened from the note does not show this round's changes")
        attachScreenshot("file change note changes", app: app)
        undo.tap()
        XCTAssertTrue(app.waitFor(10) { !undo.exists }, "undoing the file did not take")
        app.buttons[SourceText.zh("HimawariChat", "chat.file.changes.close")].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { note.label == "顺手改了 sunflower-garden.html · 已撤回" }, "the line does not show the file as undone: \(note.label)")
        attachScreenshot("file change note undone", app: app)
    }

    func testARoundThatChangedSeveralFilesListsThemAndOnlyTheUndoneOneSaysSo() {
        let app = DemoApp.launch("next-20-chat-file-notes")
        let note = app.descendants(matching: .any)["chat.fileNote.m3"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10), "a round that changed three files and said nothing shows no note")
        XCTAssertEqual(note.label, "顺手改了 3 个文件")
        note.tap()
        let garden = app.buttons["chat.fileNote.file.garden-3"].firstMatch
        let cover = app.buttons["chat.fileNote.file.cover-2"].firstMatch
        XCTAssertTrue(garden.waitForExistence(timeout: 10), "tapping the line does not list the files")
        XCTAssertTrue(cover.exists && app.buttons["chat.fileNote.file.log-2"].firstMatch.exists, "the list leaves out a changed file")
        attachScreenshot("file change note list", app: app)
        garden.tap()
        let undo = app.buttons["done-action-file-undo"]
        XCTAssertTrue(undo.waitForExistence(timeout: 10), "the file opened from the list offers no undo")
        undo.tap()
        XCTAssertTrue(app.waitFor(10) { !undo.exists }, "undoing the file did not take")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { garden.exists && garden.label.contains("已撤回") }, "the list does not show the file as undone")
        XCTAssertFalse(cover.label.contains("已撤回"), "a file that was not undone says it was")
        app.buttons[SourceText.zh("HimawariChat", "chat.file.changes.close")].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { note.isHittable }, "closing the list did not return to the chat")
        XCTAssertEqual(note.label, "顺手改了 3 个文件", "the line says undone while two files are still changed")
    }

    func testAHeldChangeShowsItsCardUnderThatRoundWithTheLinesThatWouldChange() {
        let app = DemoApp.launch("next-19-chat-held-file")
        let link = app.buttons["approval.heldFile.changes"]
        XCTAssertTrue(link.waitForExistence(timeout: 10), "a change held for your answer shows no card in the chat")
        XCTAssertTrue(app.waitFor(5) { link.label.contains("加了 1 行，删了 1 行") }, "the card does not say how much would change: \(link.label)")
        XCTAssertEqual(app.buttons.matching(identifier: "approval.heldFile.changes").count, 1, "a round you asked for also shows a held-file card")
        XCTAssertTrue(app.staticTexts["Himawari 想改 plants-vs-zombies.html"].exists, "the card does not name the file")
        XCTAssertFalse(app.buttons["approval.deletion.delete"].exists, "a change to a file is asked as a deletion")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.always")].exists, "a held file change offers to allow it from now on")
        attachScreenshot("held change card", app: app)
        link.tap()
        let line = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "删掉第 4 行：<title>植物大战僵尸</title>")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the held change page does not show the line that would go")
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "还没改，你同意了才改")).firstMatch.exists, "the page does not say nothing was changed yet")
        attachScreenshot("held change lines", app: app)
        app.buttons["关闭"].firstMatch.tap()
        XCTAssertTrue(app.waitFor(5) { !line.exists }, "closing the changes did not return to the chat")
    }

    func testABookingShowsOneCardWithWhatIsHandedOverAndWhatElseHappens() {
        let app = DemoApp.launch("next-20-chat-booking-card")
        XCTAssertTrue(app.staticTexts["提交这个预约？"].waitForExistence(timeout: 10), "a booking about to be submitted shows no card in the chat")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["12 月 29 日（二）18:30", "2 人，只订座，到店付钱", "姓名、电话"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        XCTAssertTrue(app.staticTexts["提交后会顺带注册成这个网站的会员。"].exists, "the card hides that submitting also signs you up")
        XCTAssertTrue(app.buttons["提交"].exists && app.buttons["先不提交"].exists, "the card does not offer to submit or hold off")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.always")].exists, "a submission offers to allow it from now on")
        XCTAssertFalse(said("090-0000-0000").exists, "the chat card prints the phone number itself")
        attachScreenshot("booking card", app: app)
        app.staticTexts["提交这个预约？"].tap()
        XCTAssertTrue(said("090-0000-0000").waitForExistence(timeout: 5), "the card's page does not show exactly what gets filled in")
        attachScreenshot("booking card details", app: app)
    }

    func testRegisteringAWebsiteShowsOneCardWithTheAddressTheTermsLinkAndThatItIsFree() {
        let app = DemoApp.launch("next-20-chat-sign-up-card")
        XCTAssertTrue(app.staticTexts["用 Himawari 的名义注册天气网站？"].waitForExistence(timeout: 10), "a website about to be registered on shows no card in the chat")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["k3v9q2@siyi.example", "你的 iPhone 当场生成，存进保险箱", "不花钱"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        let terms = app.descendants(matching: .any)["approval.link"].firstMatch
        XCTAssertTrue(terms.exists, "the terms on the card are not a link")
        XCTAssertTrue(said("weather.example.com").exists, "the card does not say which site the link opens")
        XCTAssertFalse(said("weather.example.com/terms").exists, "the card prints the whole address")
        XCTAssertTrue(DemoApp.isFingerSized(terms.frame.height), "the terms link is too small to tap")
        XCTAssertTrue(app.buttons["注册"].exists && app.buttons["先不注册"].exists, "the card does not offer to register or hold off")
        attachScreenshot("sign-up card", app: app)
    }

    func testAnAppCardSaysWhatIsDoneToWhatAndOffersToOpenOnlyAThingWithNoKnownName() {
        let app = DemoApp.launch("next-33-chat-app-card")
        XCTAssertTrue(app.staticTexts["在 Notion 里新建页面"].waitForExistence(timeout: 10), "a change in a connected app shows no card in the chat")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["一个数据库", "周末采购", "点了 10 秒后才做，这段时间能撤回。", "www.notion.so"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        let open = app.descendants(matching: .any)["approval.link"].firstMatch
        XCTAssertTrue(open.exists && open.label.contains("在 Notion 里打开"), "a thing with no known name cannot be opened from the card")
        XCTAssertTrue(DemoApp.isFingerSized(open.frame.height), "the open link is too small to tap")
        for inside in ["77aa11bb", "app_action"] { XCTAssertFalse(said(inside).exists, "the card shows \(inside)") }
        attachScreenshot("app card with a page to open", app: app)
        app.terminate()

        let named = DemoApp.launch("next-33-chat-app-card-named")
        XCTAssertTrue(named.staticTexts["在 Notion 里新建页面"].waitForExistence(timeout: 10), "a change in a connected app shows no card in the chat")
        XCTAssertTrue(named.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "旅行清单")).firstMatch.exists, "the card does not call the database by its name")
        XCTAssertTrue(named.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "点了 10 秒后才做，这段时间能撤回。")).firstMatch.exists, "the card cuts off what the tap does")
        XCTAssertFalse(named.descendants(matching: .any)["approval.link"].exists, "a thing already called by its name still offers to be opened")
        attachScreenshot("app card with the real name", app: named)
    }

    func testAPaymentCardSaysTheShopTheTotalAndWhatItIsPaidWithAndOpensThePage() {
        let app = DemoApp.launch("next-23-chat-payment-card")
        let total = app.descendants(matching: .any)["payment.total"].firstMatch
        XCTAssertTrue(total.waitForExistence(timeout: 10), "a payment waiting for approval shows no total in the chat")
        XCTAssertTrue(total.label.contains("¥3,480"), "the card's total is \(total.label)")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["豆の店 · mame.example", "中焙咖啡豆 200 g，2 包", "¥480", "店里存着的 Visa ••4242", "12 月 26 日，家里", "没拆封 8 天内能退", "不会再扣钱"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        XCTAssertTrue(app.buttons["付 ¥3,480"].exists && app.buttons["不买"].exists, "the card does not offer to pay or not to buy")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.always")].exists, "a payment offers to allow it from now on")
        XCTAssertFalse(said("只这一次").exists, "a payment talks about a choice the card does not have")
        XCTAssertFalse(app.descendants(matching: .any)["payment.notice"].exists, "a first payment card says something changed")
        attachScreenshot("payment card", app: app)
        let close = app.buttons["browser.live.close"].firstMatch
        XCTAssertFalse(close.exists, "the page opened before it was asked for")
        app.descendants(matching: .any)["payment.page"].firstMatch.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5), "the card does not open the page it was read from")
    }

    func testAPaymentWhoseTotalChangedSaysItWasNotPaidAndAsksForTheNewTotal() {
        let app = DemoApp.launch("next-23-chat-payment-changed")
        let notice = app.descendants(matching: .any)["payment.notice"].firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "a changed total does not say nothing was paid")
        XCTAssertEqual(notice.label, "没付，总价变了")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["你同意的", "¥3,480", "运费从“¥480”变成“¥980”"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        XCTAssertTrue(app.buttons["付 ¥3,980"].exists, "the button does not name the new total")
        XCTAssertFalse(app.buttons["付 ¥3,480"].exists, "the card still offers the old total")
        attachScreenshot("payment card changed", app: app)
    }

    func testASiteThatRefusesTheCloudBrowserAsksOnceForYourMacWithThreeAnswers() {
        let app = DemoApp.launch("next-21-chat-mac-card")
        XCTAssertTrue(app.staticTexts["用你 Mac 的 Chrome 打开 jal.example？"].waitForExistence(timeout: 10), "no card asks to open the refused site on the Mac")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        for words in ["查 12 月 29 日东京到大阪的航班", "你家的网络，你在这个网站的登录", "Chrome 的历史记录"] {
            XCTAssertTrue(said(words).exists, "the card does not say \(words)")
        }
        XCTAssertTrue(app.buttons["只这一次"].exists && app.buttons["不用"].exists, "the card does not offer once or no")
        XCTAssertTrue(app.buttons[SourceText.zh("HimawariManage", "macChrome.always")].exists, "the card does not offer to always use the Mac for this site")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "macChrome.openMyself")].exists, "a Mac that is connected offers opening the site yourself")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.thisTask")].exists, "the card also shows the general picker")
        attachScreenshot("mac chrome card", app: app)
    }

    func testAMacThatIsAwayOffersToGoOnLaterOrToOpenTheSiteYourselfAndNeverSaysItIsWorking() {
        let app = DemoApp.launch("next-21-chat-mac-away-card")
        XCTAssertTrue(app.staticTexts["这个网站要用你的 Mac，但它现在没连着"].waitForExistence(timeout: 10), "no card says the Mac is not connected")
        XCTAssertTrue(app.buttons["Mac 连上后接着办"].exists && app.buttons["不用"].exists, "the card does not offer to go on later or to drop it")
        XCTAssertTrue(app.buttons[SourceText.zh("HimawariManage", "macChrome.openMyself")].exists, "the card does not offer opening the site yourself")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "macChrome.always")].exists, "a Mac that is away offers to always use it")
        XCTAssertFalse(app.descendants(matching: .any)["chat.process.inProgress"].firstMatch.exists, "the chat says it is working while the Mac is away")
        attachScreenshot("mac away card", app: app)
    }

    func testAMacAppAskedAboutOnThePhoneCanOnlyBeAllowedOnceAndSaysWhereAlwaysIs() {
        let app = DemoApp.launch("next-21-chat-mac-app-card")
        XCTAssertTrue(app.staticTexts["要用你 Mac 上的 WPS Office"].waitForExistence(timeout: 10), "no card names the Mac app")
        let said = { (words: String) in app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }
        XCTAssertTrue(said("改 10 月房租那一格").exists, "the card does not say what will be done")
        XCTAssertTrue(said(SourceText.zh("HimawariManage", "macApp.elsewhere")).exists, "the card does not say where always can be chosen")
        XCTAssertTrue(app.buttons["只这一次"].exists && app.buttons["不用"].exists, "the card does not offer once or no")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "macApp.always")].exists, "the phone offers an answer that only the Mac can keep")
        XCTAssertFalse(app.buttons[SourceText.zh("HimawariManage", "allowance.thisTask")].exists, "the card also shows the general picker")
        attachScreenshot("mac app card", app: app)
    }

    func testTheWorkingRowOpensThisRoundsSteps() {
        let app = DemoApp.launch("16-chat-states-5-answering")
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the working row cannot be tapped")
        XCTAssertFalse(app.descendants(matching: .any)["chat.file.writing"].firstMatch.exists, "a round that writes no file shows a file card")
        row.tap()
        let steps = SourceText.zh("HimawariChat", "process.sheet.title")
        XCTAssertTrue(app.navigationBars[steps].waitForExistence(timeout: 5), "tapping the row did not open this round's steps")
    }

    func testAShortRoundShowsNoClockAndNoSize() {
        let app = DemoApp.launch("16-chat-states-5-answering")
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10), "the answering row is not on screen")
        XCTAssertTrue(row.label.contains("正在查路线"), "the answering row says \(row.label)")
        XCTAssertFalse(row.label.contains("·"), "a six-second round shows a clock or a size: \(row.label)")
    }

    func testSendingWhileReadingHistoryBringsTheMessageIntoViewAndTheInputStaysStill() {
        let app = DemoApp.launch("next-17-chat-live")
        let field = input(in: app)
        let jump = app.buttons["chat.jumpLatest"].firstMatch
        for _ in 0..<6 where !jump.isHittable {
            app.swipeDown()
        }
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { jump.isHittable }, "scrolling up the chat did not leave the latest message")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        let said = "回程订几点"
        field.typeText(said)
        let send = sendButton(in: app)
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        let before = field.frame
        send.tap()
        var tops: [CGFloat] = []
        var shownAt: Int?
        for sample in 0..<20 {
            Thread.sleep(forTimeInterval: 0.1)
            let shot = LiveChatShot(app)
            tops.append(shot.input.minY)
            if shownAt == nil, let bubble = shot.lowest(saying: said), bubble.minY >= shot.window.minY, bubble.maxY <= shot.input.minY + 1 {
                shownAt = sample
            }
        }
        attachScreenshot("sent-from-history", app: app)
        let moved = tops.map { abs($0 - before.minY) }.max() ?? 0
        XCTAssertLessThanOrEqual(moved, 2, "the input moved \(moved) points after sending: \(tops)")
        XCTAssertNotNil(shownAt, "the message sent while reading history was not brought into view above the input within 2 seconds")
    }

    func testTappingAnywhereOnTheInputBarBringsUpTheKeyboard() {
        let app = DemoApp.launch("04-chat")
        let field = input(in: app)
        let frame = field.frame
        let spots: [(String, CGVector)] = [
            ("above the text", CGVector(dx: frame.midX, dy: frame.minY - 5)),
            ("below the text", CGVector(dx: frame.midX, dy: frame.maxY + 5)),
            ("left of the text", CGVector(dx: frame.minX - 6, dy: frame.midY)),
            ("on the text", CGVector(dx: frame.midX, dy: frame.midY)),
        ]
        let origin = app.coordinate(withNormalizedOffset: .zero)
        var missed: [String] = []
        for (name, spot) in spots {
            origin.withOffset(spot).tap()
            let up = DemoApp.waitUntil(timeout: 3) {
                app.keyboards.firstMatch.exists && ((field.value(forKey: "hasKeyboardFocus") as? Bool) ?? false)
            }
            if !up {
                missed.append("\(name) at \(spot)")
                attachScreenshot("input-bar-missed", app: app)
                continue
            }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
            XCTAssertTrue(DemoApp.waitUntil(timeout: 3) { !app.keyboards.firstMatch.exists }, "tapping the chat above the bar did not put the keyboard away")
        }
        XCTAssertTrue(missed.isEmpty, "tapping the input bar here did nothing: \(missed)")
    }

    func testTheChatFollowsTheAnswerLineByLineWhileItIsWritten() {
        let app = DemoApp.launch("next-17-chat-live")
        let field = input(in: app)
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        field.typeText("帮我排一下")
        let send = sendButton(in: app)
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        send.tap()
        var checked = 0
        var hidden: [String] = []
        var hiddenBefore = false
        var last = 0
        var movedAt = Date()
        while Date().timeIntervalSince(movedAt) < 8, last < LiveChatShot.lines {
            Thread.sleep(forTimeInterval: 0.4)
            let shot = LiveChatShot(app)
            guard let (line, frame) = shot.latestLine() else { continue }
            if line > last { movedAt = Date() }
            last = line
            checked += 1
            let behind = frame.minY >= shot.input.minY - 4 || frame.maxY <= shot.window.minY
            if behind, hiddenBefore { hidden.append("第\(line)步 at \(frame) input \(shot.input.minY)") }
            hiddenBefore = behind
        }
        attachScreenshot("followed-the-answer", app: app)
        XCTAssertEqual(last, LiveChatShot.lines, "the newest line on screen stopped moving for 8 seconds before the answer finished, last line seen was \(last)")
        XCTAssertGreaterThan(checked, 5, "too few looks at the answer while it was written")
        XCTAssertTrue(hidden.isEmpty, "the newest line of the answer was behind the input while it was being written: \(hidden)")
    }

    func testAnAnswerWrittenAFewCharactersAtATimeNeverCoversTheMessageAboveAndItsNewestLineStaysInView() {
        let app = DemoApp.launch("next-17-chat-live-tokens")
        let field = input(in: app)
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        field.typeText("帮我排一下")
        let send = sendButton(in: app)
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        send.tap()
        var looks = 0
        var last = 0
        var movedAt = Date()
        var covered: [String] = []
        var hidden: [String] = []
        var hiddenBefore = false
        var grew: Set<Int> = []
        while Date().timeIntervalSince(movedAt) < 8, last < LiveChatShot.lines {
            Thread.sleep(forTimeInterval: 0.2)
            let shot = LiveChatShot(app)
            guard let (line, frame) = shot.latestLine() else { continue }
            if line > last { movedAt = Date() }
            last = line
            looks += 1
            if line < LiveChatShot.lines { grew.insert(line) }
            if let asked = shot.lowest(saying: "帮我排一下"), let first = shot.lowest(startingWith: "第1步"), first.minY < asked.maxY - 1 {
                covered.append("第\(line)步时 第1步 \(first) 你的消息 \(asked)")
            }
            let behind = frame.maxY > shot.input.minY + Self.lineGlidingIn || frame.minY < shot.window.minY
            if behind, hiddenBefore {
                hidden.append("第\(line)步 \(frame) 输入框 \(shot.input.minY)")
            }
            hiddenBefore = behind
        }
        var handover: [String] = []
        var held: CGRect?
        var atRest = false
        let settled = Date().addingTimeInterval(Self.handoverWatch)
        while last == LiveChatShot.lines, Date() < settled {
            Thread.sleep(forTimeInterval: 0.15)
            let shot = LiveChatShot(app)
            guard let (line, label, frame) = shot.latestParagraph(), line == LiveChatShot.lines else {
                handover.append("第\(LiveChatShot.lines)步不见了")
                continue
            }
            if frame.maxY > shot.input.minY + Self.lineGlidingIn { handover.append("第\(line)步被输入框挡住 \(frame) 输入框 \(shot.input.minY)") }
            guard label.hasSuffix(Self.tokenAnswerEnding) else { continue }
            if let held, !(-2...Self.lineGlidingIn).contains(held.minY - frame.minY) { handover.append("第\(line)步从 \(held.minY) 跳到 \(frame.minY)") }
            held = frame
            atRest = frame.maxY <= shot.input.minY + 1
        }
        attachScreenshot("answer-written-in-small-pieces", app: app)
        XCTAssertTrue(atRest, "the finished answer came to rest behind the input box: \(held.map { "\($0)" } ?? "never seen")")
        XCTAssertGreaterThan(looks, 10, "too few looks at the answer while it was written")
        XCTAssertGreaterThanOrEqual(grew.count, LiveChatShot.lines / 4, "the answer on screen did not grow while it was written, the paragraphs seen before the last one were \(grew.sorted())")
        XCTAssertEqual(last, LiveChatShot.lines, "the newest line on screen stopped moving for 8 seconds before the answer finished, last line seen was \(last)")
        XCTAssertTrue(covered.isEmpty, "the answer being written was drawn over the message above it: \(covered.prefix(5))")
        XCTAssertTrue(hidden.isEmpty, "the newest line of the answer stayed out of view while it was written: \(hidden.prefix(5))")
        XCTAssertNotNil(held, "the last paragraph of the answer never showed its full text")
        XCTAssertTrue(handover.isEmpty, "when the answer finished it did not stay where it was: \(handover.prefix(5))")
    }

    static let handoverWatch: TimeInterval = 2.5
    static let lineGlidingIn: CGFloat = 26
    static let tokenAnswerEnding = "什么时候。"

    func testInALongChatTheAnswerThatStartsRightAfterSendingEndsInViewAfterTheKeyboardCloses() {
        let app = DemoApp.launch("next-17-chat-live-long")
        let field = input(in: app)
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "tapping the input did not bring up the keyboard")
        field.typeText("帮我排一下")
        let send = sendButton(in: app)
        XCTAssertTrue(send.waitForExistence(timeout: 5), "typing did not bring up the send button")
        send.tap()
        closeKeyboardBelowTheWorkingRow(in: app)
        var seen: String?
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            Thread.sleep(forTimeInterval: 0.5)
            let shot = LiveChatShot(app)
            guard let (line, frame) = shot.latestLine() else {
                seen = "no line of the answer on screen"
                continue
            }
            seen = "第\(line)步 at \(frame) input \(shot.input.minY)"
            if line == LiveChatShot.lines, frame.minY >= shot.window.minY, frame.maxY <= shot.input.minY + 1 { break }
        }
        attachScreenshot("long-chat-answer-end", app: app)
        XCTAssertFalse(app.navigationBars[SourceText.zh("HimawariChat", "process.sheet.title")].exists, "closing the keyboard opened this round's steps, which cover the answer")
        let shot = LiveChatShot(app)
        let end = shot.latestLine()
        XCTAssertEqual(end?.0, LiveChatShot.lines, "the finished answer's last line is not on screen in a long chat after sending and closing the keyboard; last look: \(seen ?? "none")")
        if let frame = end?.1 {
            XCTAssertLessThanOrEqual(frame.maxY, shot.input.minY + 1, "the finished answer's last line is behind the input: \(frame) input \(shot.input.minY)")
        }
    }

    func testReadingEarlierMessagesStaysStillWhileNewMessagesArrive() {
        let app = DemoApp.launch("next-17-chat-arrivals")
        XCTAssertTrue(input(in: app).waitForExistence(timeout: 10), "the chat did not open")
        for _ in 0..<3 { app.swipeDown() }
        Thread.sleep(forTimeInterval: 1.5)
        let before = LiveChatShot(app)
        guard let held = before.nearestToMiddle() else {
            XCTFail("no message text in the middle of the screen after scrolling up")
            return
        }
        Thread.sleep(forTimeInterval: 5)
        let after = LiveChatShot(app)
        let moved = after.closest(to: held).map { abs($0.minY - held.frame.minY) }
        attachScreenshot("reading-while-arrivals", app: app)
        XCTAssertNotNil(moved, "the message being read (\(held.label.prefix(20))) left the screen while new messages arrived")
        XCTAssertLessThanOrEqual(moved ?? .infinity, 2, "the message being read (\(held.label.prefix(20))) moved \(moved ?? -1) points while new messages arrived at the end")
    }

    func testTypingWhileItWorksKeepsStopBesideSend() {
        let app = DemoApp.launch("16-chat-states-8-writing-file")
        let field = input(in: app)
        XCTAssertTrue(app.buttons["chat.stop"].firstMatch.exists, "no stop button while it works")
        field.tap()
        field.typeText("顺便看看奈良")
        XCTAssertTrue(sendButton(in: app).waitForExistence(timeout: 5), "typing did not bring up send")
        XCTAssertTrue(app.descendants(matching: .any)["chat.stopBesideSend"].firstMatch.exists, "typing while it works hid the stop button")
    }

    private func closeKeyboardBelowTheWorkingRow(in app: XCUIApplication) {
        let row = app.descendants(matching: .any)["chat.process.inProgress"].firstMatch
        let field = input(in: app)
        var y = app.frame.minY + app.frame.height * 0.3
        if row.waitForExistence(timeout: 5) { y = min(row.frame.maxY + 40, field.frame.minY - 30) }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.97, dy: y)).tap()
    }

    private func labelled(_ text: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func input(in app: XCUIApplication) -> XCUIElement {
        let field = app.descendants(matching: .any)["chat.input"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10), "the chat input is not on screen")
        return field
    }

    private func sendButton(in app: XCUIApplication) -> XCUIElement {
        app.buttons["chat.send"].firstMatch
    }

    private func shows(_ text: String, in app: XCUIApplication) -> Bool {
        let field = input(in: app)
        if field.placeholderValue == text || (field.value as? String) == text || field.label == text { return true }
        return app.descendants(matching: .any)[text].exists
    }

    func testAChosenBubbleColorShowsOnYourMessageAndNoChoiceKeepsTheDefault() throws {
        let ocean: (red: Double, green: Double, blue: Double) = (47, 95, 143)
        let chosen = try ownerBubbleColor(arguments: ["-himawari.appearance.ownerBubble", "ocean"])
        XCTAssertLessThan(distance(chosen, ocean), 12, "your bubble is not the Ocean color after choosing it: \(chosen)")
        let untouched = try ownerBubbleColor(arguments: [])
        XCTAssertGreaterThan(distance(untouched, ocean), 60, "your bubble is already Ocean without anyone choosing it: \(untouched)")
        let unknown = try ownerBubbleColor(arguments: ["-himawari.appearance.ownerBubble", "no-such-color"])
        XCTAssertLessThan(distance(unknown, untouched), 6, "an unknown stored color changed the bubble: \(unknown) instead of \(untouched)")
    }

    func distance(_ a: (red: Double, green: Double, blue: Double), _ b: (red: Double, green: Double, blue: Double)) -> Double {
        ((a.red - b.red) * (a.red - b.red) + (a.green - b.green) * (a.green - b.green) + (a.blue - b.blue) * (a.blue - b.blue)).squareRoot()
    }

    func ownerBubbleColor(arguments: [String]) throws -> (red: Double, green: Double, blue: Double) {
        let app = DemoApp.launch("04-chat", arguments: arguments)
        defer { app.terminate() }
        let text = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "周五去大阪见田中")).firstMatch
        XCTAssertTrue(text.waitForExistence(timeout: 10), "your message is not on screen")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { text.isHittable }, "your message cannot be touched")
        Thread.sleep(forTimeInterval: 1)
        attachScreenshot("owner-bubble-\(arguments.last ?? "default")", app: app)
        let window = app.windows.firstMatch
        let image = try XCTUnwrap(window.screenshot().image.cgImage, "could not take a screenshot of the chat")
        let scale = Double(image.width) / Double(window.frame.width)
        let area = text.frame.offsetBy(dx: -window.frame.minX, dy: -window.frame.minY)
        return try XCTUnwrap(Self.mostCommonColor(of: image, in: area, scale: scale), "could not read the colors under your message")
    }

    static func mostCommonColor(of image: CGImage, in area: CGRect, scale: Double) -> (red: Double, green: Double, blue: Double)? {
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        let left = max(0, Int(area.minX * scale))
        let right = min(width, Int(area.maxX * scale))
        let top = max(0, Int(area.minY * scale))
        let bottom = min(height, Int(area.maxY * scale))
        guard drawn, left < right, top < bottom else { return nil }
        var counts: [UInt32: Int] = [:]
        for y in stride(from: top, to: bottom, by: 2) {
            for x in stride(from: left, to: right, by: 2) {
                let index = (y * width + x) * 4
                let key = UInt32(pixels[index]) << 16 | UInt32(pixels[index + 1]) << 8 | UInt32(pixels[index + 2])
                counts[key, default: 0] += 1
            }
        }
        guard let common = counts.max(by: { $0.value < $1.value })?.key else { return nil }
        return (Double(common >> 16 & 0xFF), Double(common >> 8 & 0xFF), Double(common & 0xFF))
    }
}

enum InkSample {
    static let text = 0.6
    static let fadedText = 0.85

    static func share(of image: CGImage, in frame: CGRect, rows: ClosedRange<CGFloat>, columns: [ClosedRange<CGFloat>], darkerThan limit: Double = text) -> Double {
        share(of: image, in: frame, rows: rows, columns: columns) { red, green, blue in
            0.2126 * red + 0.7152 * green + 0.0722 * blue < limit * 255
        }
    }

    static func redShare(of image: CGImage, in frame: CGRect, area: CGRect) -> Double {
        share(of: image, in: frame, rows: area.minY...area.maxY, columns: [area.minX...area.maxX]) { red, green, blue in
            red > 150 && red > green * 1.8 && red > blue * 1.8
        }
    }

    private static func share(of image: CGImage, in frame: CGRect, rows: ClosedRange<CGFloat>, columns: [ClosedRange<CGFloat>], where counts: (_ red: Double, _ green: Double, _ blue: Double) -> Bool) -> Double {
        let width = image.width
        let height = image.height
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn, frame.width > 0 else { return .nan }
        let scale = CGFloat(width) / frame.width
        let top = max(0, Int(((rows.lowerBound - frame.minY) * scale).rounded()))
        let bottom = min(height, Int(((rows.upperBound - frame.minY) * scale).rounded()))
        var ink = 0
        var total = 0
        for range in columns where range.upperBound > range.lowerBound {
            let left = max(0, Int(((range.lowerBound - frame.minX) * scale).rounded()))
            let right = min(width, Int(((range.upperBound - frame.minX) * scale).rounded()))
            guard left < right, top < bottom else { continue }
            for y in top..<bottom {
                for x in left..<right {
                    let index = (y * width + x) * 4
                    if counts(Double(pixels[index]), Double(pixels[index + 1]), Double(pixels[index + 2])) { ink += 1 }
                    total += 1
                }
            }
        }
        return total == 0 ? .nan : Double(ink) / Double(total)
    }
}

@MainActor
struct LiveChatShot {
    static let lines = 24
    let window: CGRect
    let input: CGRect
    private let texts: [(label: String, frame: CGRect)]

    init(_ app: XCUIApplication) {
        let root = try? app.snapshot()
        window = root?.frame ?? app.frame
        var found: [(String, CGRect)] = []
        var field = CGRect.null
        func walk(_ node: XCUIElementSnapshot) {
            if node.identifier == "chat.input" { field = node.frame }
            if !node.label.isEmpty { found.append((node.label, node.frame)) }
            node.children.forEach(walk)
        }
        if let root { walk(root) }
        texts = found
        input = field
    }

    func lowest(saying text: String) -> CGRect? {
        texts.filter { $0.label == text }.map(\.frame).max { $0.minY < $1.minY }
    }

    func lowest(startingWith prefix: String) -> CGRect? {
        texts.filter { $0.label.hasPrefix(prefix) }.map(\.frame).max { $0.minY < $1.minY }
    }

    func nearestToMiddle() -> (label: String, frame: CGRect)? {
        texts.filter { $0.frame.height > 0 && $0.frame.minY > window.minY + 120 && $0.frame.maxY < input.minY - 40 }
            .min { abs($0.frame.midY - window.midY) < abs($1.frame.midY - window.midY) }
    }

    func closest(to held: (label: String, frame: CGRect)) -> CGRect? {
        texts.filter { $0.label == held.label }.map(\.frame)
            .min { abs($0.minY - held.frame.minY) < abs($1.minY - held.frame.minY) }
    }

    func newestListLine(below top: CGFloat) -> (Int, CGRect)? {
        let pattern = try? NSRegularExpression(pattern: #"第 (\d+) 行"#)
        var best: (Int, CGRect)?
        for (label, frame) in texts where frame.minY >= top {
            let range = NSRange(label.startIndex..., in: label)
            guard let match = pattern?.firstMatch(in: label, range: range), let digits = Range(match.range(at: 1), in: label), let line = Int(label[digits]) else { continue }
            if line > (best?.0 ?? 0) { best = (line, frame) }
        }
        return best
    }

    func latestParagraph() -> (Int, String, CGRect)? {
        guard let (line, frame) = latestLine() else { return nil }
        let label = texts.first { $0.frame == frame && $0.label.contains("第\(line)步") }?.label ?? ""
        return (line, label, frame)
    }

    func latestLine() -> (Int, CGRect)? {
        var best: (Int, CGRect)?
        for (label, frame) in texts {
            guard let range = label.range(of: #"第(\d+)步"#, options: .regularExpression) else { continue }
            let digits = label[range].dropFirst().dropLast()
            guard let line = Int(digits) else { continue }
            if line > (best?.0 ?? 0) { best = (line, frame) }
        }
        return best
    }
}

