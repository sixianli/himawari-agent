import XCTest
@testable import HimawariManage

final class ChangelogTests: XCTestCase {
    func testDaysAreNewestFirstAndSkipNoChangeAndBadNames() throws {
        let days = Changelog.days(files: [
            (name: "2026-12-09-b.txt", text: "第二条\n"),
            (name: "2026-12-09-a.txt", text: "第一条"),
            (name: "2026-12-10-x.txt", text: "新的一天"),
            (name: "2026-12-10-none.txt", text: "无"),
            (name: "notes.txt", text: "没有日期"),
            (name: "2026-12-08-empty.txt", text: "  \n"),
        ])
        XCTAssertEqual(days.map(\.date), ["2026-12-10", "2026-12-09"])
        XCTAssertEqual(days[0].items, ["新的一天"])
        XCTAssertEqual(days[1].items, ["第一条", "第二条"])
        let when = try XCTUnwrap(days[1].when)
        XCTAssertEqual(Calendar.current.dateComponents([.year, .month, .day], from: when), DateComponents(year: 2026, month: 12, day: 9))
    }

    func testBundledChangesAreReadableAndNeverEmptyText() {
        let days = Changelog.bundled()
        XCTAssertFalse(days.isEmpty)
        XCTAssertTrue(days.allSatisfy { !$0.items.isEmpty && $0.items.allSatisfy { !$0.isEmpty } })
    }
}
