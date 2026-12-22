import XCTest

@MainActor
final class PhotoUploadTests: XCTestCase {
    private let module = "HimawariChat"

    override func setUp() async throws {
        continueAfterFailure = false
    }

    func testAPhotoBeingSentSaysHowMuchTheServerHas() {
        let app = DemoApp.launch("next-19-chat-photo-sending")
        let line = app.staticTexts[SourceText.zh(module, "chat.photo.sent").replacingOccurrences(of: "%@", with: "1.2 / 2.4 MB")]
        XCTAssertTrue(line.waitForExistence(timeout: 10), "a photo on its way does not say how much of it was sent")
        XCTAssertFalse(app.staticTexts[SourceText.zh(module, "chat.queued.sending")].exists, "the plain sending line is still shown next to the upload line")
    }

    func testAPhotoCutOffByTheNetworkSaysItWillPickUpAndOffersNoResend() {
        let app = DemoApp.launch("next-19-chat-photo-offline")
        let line = app.staticTexts[SourceText.zh(module, "chat.photo.offline").replacingOccurrences(of: "%@", with: "1.2 MB")]
        XCTAssertTrue(line.waitForExistence(timeout: 10), "a photo cut off by the network does not say how much was sent and that it picks up")
        XCTAssertTrue(app.buttons[SourceText.zh(module, "chat.queued.discard")].exists, "a paused photo cannot be taken back")
        XCTAssertFalse(app.buttons[SourceText.zh(module, "chat.queued.retry")].exists, "a photo that resumes by itself still asks to be sent again")
    }

    func testAChatWithoutAPhotoOnItsWayShowsNoUploadLine() {
        let app = DemoApp.launch("16-chat-states-4-offline")
        XCTAssertTrue(app.buttons["chat.send"].waitForExistence(timeout: 10) || app.textViews.firstMatch.waitForExistence(timeout: 10), "the chat did not open")
        let sent = SourceText.zh(module, "chat.photo.sent").replacingOccurrences(of: "%@", with: "")
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", sent)).count, 0, "a chat with no photo on its way shows an upload line")
    }
}
