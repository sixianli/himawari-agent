import XCTest

@MainActor
final class ChatRowHeightTests: XCTestCase {
    private static let watched: TimeInterval = 120

    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testRowsKeepTheirHeightRoundAfterRound() {
        rounds("plain") { _, _ in }
    }

    func testRowsKeepTheirHeightWhenAskedToMeasureAgain() {
        rounds("invalidated", arguments: ["-himawari.chat.heights.heal", "invalidate"]) { _, _ in }
    }

    func testRowsKeepTheirHeightWhenConfiguredAgain() {
        rounds("reconfigured", arguments: ["-himawari.chat.heights.heal", "reconfigure"]) { _, _ in }
    }

    func testRowsKeepTheirHeightWhenInsertedWithoutABatch() {
        rounds("still", arguments: ["-himawari.chat.heights.still", "1"]) { _, _ in }
    }

    func testRowsKeepTheirHeightWhenTheListNeverHearsThatARowGrew() {
        rounds("deaf", arguments: ["-himawari.chat.heights.deaf", "1"], seconds: 60) { _, _ in }
    }

    func testRowsKeepTheirHeightWhileTheListIsDragged() {
        rounds("dragged") { app, turn in
            let list = app.collectionViews["chat.transcript"].firstMatch
            if turn % 3 == 2 { list.swipeDown(velocity: .slow) } else { list.swipeUp(velocity: .fast) }
        }
    }

    func testRowsKeepTheirHeightWhenTheAppLeavesAndComesBack() {
        rounds("left") { app, turn in
            XCUIDevice.shared.press(.home)
            Thread.sleep(forTimeInterval: turn.isMultiple(of: 2) ? 2 : 5)
            app.activate()
        }
    }

    func testRowsKeepTheirHeightWhileTheKeyboardAndAttachSheetComeAndGo() {
        rounds("covered") { app, turn in
            let field = app.descendants(matching: .any)["chat.input"].firstMatch
            if turn.isMultiple(of: 2) {
                field.tap()
                Thread.sleep(forTimeInterval: 1.5)
                app.collectionViews["chat.transcript"].firstMatch.swipeUp(velocity: .fast)
            } else {
                app.buttons[SourceText.zh("HimawariChat", "attach.add")].firstMatch.tap()
                let title = app.navigationBars[SourceText.zh("HimawariChat", "attach.title")]
                _ = title.waitForExistence(timeout: 5)
                title.buttons[SourceText.zh("HimawariChat", "common.close")].firstMatch.tap()
            }
        }
    }

    private func rounds(_ name: String, arguments: [String] = [], seconds: TimeInterval = ChatRowHeightTests.watched, disturb: (XCUIApplication, Int) -> Void) {
        let app = DemoApp.launch("motion-chat-rounds", arguments: ["-himawari.chat.heights", "1"] + arguments)
        let probe = app.descendants(matching: .any)["chat.transcript.heights"].firstMatch
        XCTAssertTrue(probe.waitForExistence(timeout: 15), "the chat does not report its row heights")
        let end = Date().addingTimeInterval(seconds)
        var turn = 0
        var stuck = 0
        while Date() < end {
            Thread.sleep(forTimeInterval: 3)
            disturb(app, turn)
            turn += 1
            let seen = ((probe.value as? String) ?? "").components(separatedBy: "STUCK").count - 1
            if seen > stuck {
                stuck = seen
                if stuck < 6 { attachScreenshot("rows-\(name)-stuck-\(stuck)", app: app) }
            }
        }
        let report = (probe.value as? String) ?? "no report"
        attachScreenshot("rows-\(name)-end", app: app)
        print("ROW_HEIGHTS \(name) \(report)")
        XCTAssertFalse(report.contains("STUCK"), "a row stayed shorter than what it draws: \(report.prefix(6000))")
    }
}
