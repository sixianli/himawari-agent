import Foundation
import XCTest
@testable import HimawariManage

final class DoneActionFactTimeTests: XCTestCase {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        return calendar
    }

    private func date(_ day: Int, _ hour: Int) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour))!
    }

    func testAnEveningReminderTimeReadsAsEveningInATwelveHourLanguage() {
        let now = date(24, 9)
        let english = M.doneActionFactTime(date(24, 20), now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
        XCTAssertTrue(english.contains("8:00") && english.contains("PM"), english)
        XCTAssertFalse(english.contains("08:00"), english)
        let japanese = M.doneActionFactTime(date(28, 20), now: now, calendar: calendar, locale: Locale(identifier: "ja_JP"))
        XCTAssertTrue(japanese.contains("20:00"), japanese)
    }

    func testAMorningReminderTimeIsNotShownAsTheEvening() {
        let now = date(24, 9)
        let english = M.doneActionFactTime(date(25, 8), now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
        XCTAssertTrue(english.contains("8:00") && english.contains("AM"), english)
    }
}
