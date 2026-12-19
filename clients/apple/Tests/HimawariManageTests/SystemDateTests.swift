import Foundation
import XCTest
@testable import HimawariManage

final class SystemDateTests: XCTestCase {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        return calendar
    }

    private func date(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 9, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    func testNamesTodayAndTomorrowInTheDeviceLanguage() {
        let now = date(2026, 12, 18, 12)
        XCTAssertTrue(SystemDate.day(date(2026, 12, 18, 8), now: now, calendar: calendar, locale: Locale(identifier: "zh_Hans")).contains("今天"))
        XCTAssertTrue(SystemDate.dayAndTime(date(2026, 12, 19, 8), now: now, calendar: calendar, locale: Locale(identifier: "en_US")).contains("Tomorrow"))
        XCTAssertTrue(SystemDate.day(date(2026, 12, 17), now: now, calendar: calendar, locale: Locale(identifier: "ja_JP")).contains("昨日"))
    }

    func testAddsTheWeekdayWithinAWeekAndTheYearOnlyForAnotherYear() {
        let now = date(2026, 12, 18, 12)
        let soon = SystemDate.dayAndTime(date(2026, 12, 21, 9), now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
        XCTAssertTrue(soon.contains("Mon"), soon)
        XCTAssertFalse(soon.contains("2026"), soon)
        let nextYear = SystemDate.day(date(2027, 2, 3), now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
        XCTAssertTrue(nextYear.contains("2027"), nextYear)
        let later = SystemDate.dayAndTime(date(2026, 12, 30, 9), now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
        XCTAssertFalse(later.contains("Wed"), later)
    }
}
