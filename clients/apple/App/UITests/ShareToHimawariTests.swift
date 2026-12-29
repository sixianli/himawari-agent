import UIKit
import XCTest

@MainActor
final class ShareToHimawariTests: XCTestCase {
    private let module = "HimawariShare"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testTheShareSwitchTurnsOffAndBackOn() {
        let app = DemoApp.launch("19-senses-share-entry")
        let title = SourceText.zh(module, "share.toggle")
        let toggle = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10), "the share page has no \(title) switch")
        XCTAssertEqual(toggle.value as? String, "1", "the \(title) switch starts off although sharing is on")
        XCTAssertTrue(DemoApp.flip(toggle, to: "0"), "tapping the \(title) switch did not turn it off")
        XCTAssertTrue(DemoApp.flip(toggle, to: "1"), "tapping the \(title) switch again did not turn it back on")
    }

    func testAtTheLargestTextSizeTheEntryPagesStartBelowTheTitleAndScrollToTheLastStep() {
        for (scene, last) in [("19-senses-share-entry", "share.step3"), ("22-gaps-1-safari-guide", "safari.note")] {
            let app = DemoApp.launch(scene, textSize: DemoApp.largestText)
            let bar = app.navigationBars.firstMatch
            XCTAssertTrue(bar.waitForExistence(timeout: 10), "\(scene) has no title bar")
            let first = app.scrollViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label != ''")).firstMatch
            XCTAssertTrue(first.waitForExistence(timeout: 5), "\(scene) does not scroll")
            XCTAssertGreaterThanOrEqual(first.frame.minY, bar.frame.maxY - 1, "\(scene) starts under the title bar")
            let end = app.staticTexts[SourceText.zh(module, last)].firstMatch
            var drags = 0
            while !(end.exists && end.isHittable), drags < 8 {
                DemoApp.drag(app, contentUp: true)
                drags += 1
            }
            XCTAssertTrue(end.exists && end.isHittable, "\(scene) never shows its last words")
            app.terminate()
        }
    }

    func testTheShareSheetShowsThePictureOpensTheKeyboardAndCanSendWithoutWords() {
        let app = DemoApp.launch("19-senses-6-share-sheet")
        let picture = app.images["handover.picture"].firstMatch
        XCTAssertTrue(picture.waitForExistence(timeout: 10), "the share sheet does not show the shared screenshot")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { app.keyboards.firstMatch.exists }, "the keyboard did not come up by itself")
        let send = app.buttons["handover.send"].firstMatch
        XCTAssertTrue(send.isHittable, "the send button is covered or missing")
        XCTAssertTrue(send.isEnabled, "the send button is greyed out although nothing has to be written")
        XCTAssertTrue(app.buttons["handover.cancel"].firstMatch.isHittable, "the cancel button is covered or missing")
        XCTAssertFalse(app.staticTexts[SourceText.zh(module, "sheet.note.page")].exists, "the old note about reading only is still there")
        let field = app.descendants(matching: .any)["handover.request"].firstMatch
        field.typeText("这是什么")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { ((field.value as? String) ?? "").contains("这是什么") }, "typing did not go into the request field")
        XCTAssertTrue(send.isHittable, "the keyboard covers the send button while typing")
    }

    func testAnExportedChatShowsItsNameAndSizeAndCanBeSentWithoutWords() {
        let app = DemoApp.launch("19-senses-6j-share-exported-chat")
        let card = app.descendants(matching: .any)["handover.card"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 10), "the share sheet does not show the file")
        XCTAssertTrue(card.label.contains("[LINE] 和小林的聊天.txt"), "the sheet does not name the file: \(card.label)")
        XCTAssertTrue(card.label.contains("471"), "the sheet does not say how big the file is: \(card.label)")
        XCTAssertFalse(app.images["handover.picture"].exists, "a text file is shown as a picture")
        XCTAssertTrue(app.buttons["handover.send"].firstMatch.isEnabled, "the file can't be sent without writing something")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "share-exported-chat"
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testMoreItemsThanTheServerAllowsSaysHowManyAndCannotBeSent() {
        let app = DemoApp.launch("19-senses-6b-share-too-many")
        let line = app.staticTexts["handover.line"].firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 10), "the sheet does not say that too many were picked")
        XCTAssertTrue(line.label.contains("2") && line.label.contains("3"), "the sheet does not name the server limit and the picked count: \(line.label)")
        XCTAssertFalse(app.buttons["handover.send"].firstMatch.isEnabled, "the send button works although the server would refuse this many")
    }

    func testTheSheetSpeaksTheLanguageTheAppUsesNotTheSystemOne() {
        let app = DemoApp.launch("19-senses-6g-share-app-language")
        let send = app.buttons["handover.send"].firstMatch
        XCTAssertTrue(send.waitForExistence(timeout: 10), "the share sheet has no send button")
        XCTAssertEqual(send.label, "Send", "the sheet ignores the language the app saved and shows \(send.label)")
        XCTAssertNotEqual(send.label, SourceText.zh(module, "compose.send"), "the sheet follows the system language instead of the app")
    }

    func testWhatYouSaidOnThisSiteBeforeFillsTheFieldWithOneTapAndThenGetsOutOfTheWay() {
        let app = DemoApp.launch("19-senses-6h-share-said-before")
        let phrases = app.buttons.matching(identifier: "handover.phrase")
        XCTAssertTrue(phrases.firstMatch.waitForExistence(timeout: 10), "the sheet does not offer what was said on this site before")
        XCTAssertEqual(phrases.allElementsBoundByIndex.map { $0.label }, ["翻译一下", "收藏"], "the sheet offers something else than this site's own phrases, newest first")
        XCTAssertTrue(app.staticTexts["handover.said"].firstMatch.exists, "the phrases have no heading")
        let first = phrases.firstMatch
        XCTAssertTrue(DemoApp.isFingerSized(first.frame.height), "the phrase is smaller than a finger")
        XCTAssertTrue(first.isHittable, "the keyboard covers the phrases")
        first.tap()
        let field = app.descendants(matching: .any)["handover.request"].firstMatch
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { (field.value as? String) == "翻译一下" }, "tapping the phrase did not write it into the field")
        XCTAssertTrue(DemoApp.waitUntil(timeout: 5) { !phrases.firstMatch.exists }, "the phrases stay after the field was filled and could overwrite it")
        XCTAssertTrue(app.buttons["handover.send"].firstMatch.isEnabled, "the filled sheet cannot be sent")
    }

    func testTheFirstShareFromASiteOffersNoPhrases() {
        let app = DemoApp.launch("19-senses-6i-share-first-time-on-a-site")
        XCTAssertTrue(app.descendants(matching: .any)["handover.request"].firstMatch.waitForExistence(timeout: 10), "the sheet has no request field")
        XCTAssertFalse(app.staticTexts["handover.said"].firstMatch.exists, "the heading shows although nothing was ever said on this site")
        XCTAssertFalse(app.buttons["handover.phrase"].firstMatch.exists, "another site's phrases are offered here")
    }
}
