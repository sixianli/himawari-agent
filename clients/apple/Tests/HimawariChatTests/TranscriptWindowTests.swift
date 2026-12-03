import XCTest
@testable import HimawariChat

final class TranscriptWindowTests: XCTestCase {
    private let rows = Array(0..<1000)

    func testAShortConversationIsShownWhole() {
        let window = TranscriptWindow(screenHeight: 800, minRowHeight: 40)
        let few = Array(0..<10)
        XCTAssertEqual(Array(window.shown(few)), few)
        XCTAssertFalse(window.hidesRows(of: few.count))
    }

    func testALongConversationShowsOnlyTheNewestScreens() {
        let window = TranscriptWindow(screenHeight: 800, minRowHeight: 40)
        XCTAssertEqual(window.rowsPerStep, 60)
        let shown = Array(window.shown(rows))
        XCTAssertEqual(shown.count, 60)
        XCTAssertEqual(shown.last, 999)
        XCTAssertEqual(shown.first, 940)
        XCTAssertTrue(window.hidesRows(of: rows.count))
    }

    func testEachStepRevealsOneMoreScreenfulFromTheTop() {
        var window = TranscriptWindow(screenHeight: 800, minRowHeight: 40)
        window.steps = 2
        let shown = Array(window.shown(rows))
        XCTAssertEqual(shown.count, 180)
        XCTAssertEqual(shown.last, 999)
    }

    func testTheWindowScalesWithTheScreenNotAFixedCount() {
        let tall = TranscriptWindow(screenHeight: 1600, minRowHeight: 40)
        let short = TranscriptWindow(screenHeight: 400, minRowHeight: 40)
        XCTAssertEqual(tall.rowsPerStep, short.rowsPerStep * 4)
    }

    func testShowingAllRevealsEverythingAndResetGoesBack() {
        var window = TranscriptWindow(screenHeight: 800, minRowHeight: 40)
        window.showsAll = true
        XCTAssertEqual(window.shown(rows).count, 1000)
        XCTAssertFalse(window.hidesRows(of: 1000))
        window.reset()
        XCTAssertEqual(window.shown(rows).count, 60)
    }
}
