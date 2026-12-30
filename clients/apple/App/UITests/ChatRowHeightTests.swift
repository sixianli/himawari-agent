import XCTest

@MainActor
final class ChatRowHeightTests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = true
    }

    func testNoRowCoversAnotherWhileAnswersAreWrittenRoundAfterRound() {
        rounds("plain") { _, _ in }
    }

    func testNoRowCoversAnotherWhileTheListIsDraggedDuringAnswers() {
        rounds("dragged") { app, turn in
            let list = app.collectionViews["chat.transcript"].firstMatch
            if turn % 3 == 2 { list.swipeDown(velocity: .slow) } else { list.swipeUp(velocity: .fast) }
        }
    }

    func testScrollingThroughALongChatMeasuresEachRowOnce() {
        let app = DemoApp.launch("next-17-chat-live-long", arguments: ["-himawari.chat.heights", "1"])
        let list = app.collectionViews["chat.transcript"].firstMatch
        let probe = app.descendants(matching: .any)["chat.transcript.heights"].firstMatch
        XCTAssertTrue(probe.waitForExistence(timeout: 15), "the chat does not report its row heights")
        for _ in 0..<18 { list.swipeDown(velocity: .fast) }
        for _ in 0..<18 { list.swipeUp(velocity: .fast) }
        Thread.sleep(forTimeInterval: 1)
        let report = (probe.value as? String) ?? ""
        print("UI_ROW_MEASURES \(report.replacingOccurrences(of: "\n", with: " | "))")
        let measured = report.components(separatedBy: "rowsMeasured=").last.flatMap { Int($0.prefix { $0.isNumber }) } ?? 0
        XCTAssertGreaterThan(measured, 40, "too few rows came into view to say anything: \(report.prefix(300))")
        XCTAssertTrue(report.contains("again=[]"), "a row was measured more than once in one pass up and down: \(report.prefix(6000))")
        XCTAssertTrue(report.contains("corrected=[]"), "a finished message changed its height while the list was scrolled: \(report.prefix(6000))")
    }

    func testACardThatFillsInAfterItOpensGetsTheRoomItDraws() {
        for followsMidLayout in ["1", "0"] {
            let app = DemoApp.launch("next-23-chat-phone-card-later", arguments: ["-himawari.chat.heights", "1", "-himawari.chat.followsMidLayout", followsMidLayout])
            let probe = app.descendants(matching: .any)["chat.transcript.heights"].firstMatch
            XCTAssertTrue(probe.waitForExistence(timeout: 15), "the chat does not report its row heights")
            XCTAssertTrue(app.buttons["打过去"].waitForExistence(timeout: 10), "the card did not come")
            Thread.sleep(forTimeInterval: 3)
            let report = (probe.value as? String) ?? ""
            attachScreenshot("card-fills-in-\(followsMidLayout)", app: app)
            print("UI_CARD_FILLS_IN mid=\(followsMidLayout) hittable=\(app.buttons["打过去"].isHittable) \(report.replacingOccurrences(of: "\n", with: " | "))")
            if followsMidLayout == "0" {
                XCTAssertFalse(report.contains("STUCK"), "the card stayed in a row shorter than itself: \(report.prefix(6000))")
            }
            app.terminate()
        }
    }

    private func rounds(_ name: String, disturb: (XCUIApplication, Int) -> Void) {
        let app = DemoApp.launch("motion-chat-rounds", arguments: ["-himawari.chat.heights", "1"])
        let probe = app.descendants(matching: .any)["chat.transcript.heights"].firstMatch
        XCTAssertTrue(probe.waitForExistence(timeout: 15), "the chat does not report its row heights")
        let end = Date().addingTimeInterval(45)
        var turn = 0
        var report = ""
        while Date() < end, !report.contains("STUCK") {
            Thread.sleep(forTimeInterval: 3)
            disturb(app, turn)
            turn += 1
            report = (probe.value as? String) ?? ""
        }
        attachScreenshot("rows-\(name)", app: app)
        print("UI_ROW_HEIGHTS \(name) \(report.replacingOccurrences(of: "\n", with: " | "))")
        XCTAssertFalse(report.contains("STUCK"), "a row stayed shorter than what it draws, or over another row: \(report.prefix(6000))")
        let changes = report.components(separatedBy: "changes=").last.flatMap { Int($0.prefix { $0.isNumber }) } ?? 0
        XCTAssertGreaterThan(changes, 12, "too few rounds were played to say anything: \(report.prefix(300))")
    }
}
