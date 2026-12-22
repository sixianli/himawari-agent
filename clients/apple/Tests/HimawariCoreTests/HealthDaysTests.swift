import Foundation
import HimawariCore
import Testing

@Suite struct HealthDaysTests {
    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        return calendar
    }()

    static func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    @Test func aNightBelongsToTheDayYouWakeUpAndOverlapsFromTwoSourcesCountOnce() throws {
        let window = try #require(HealthDays.sleepWindow(day: Self.at(8, 0), calendar: Self.calendar))
        #expect(window.start == Self.at(7, 18))
        #expect(window.end == Self.at(8, 18))
        let watch = DateInterval(start: Self.at(7, 23, 30), end: Self.at(8, 3))
        let phone = DateInterval(start: Self.at(8, 1), end: Self.at(8, 4))
        let afterWaking = DateInterval(start: Self.at(8, 5), end: Self.at(8, 6, 30))
        let previousNight = DateInterval(start: Self.at(7, 1), end: Self.at(7, 7))
        let night = try #require(HealthDays.night([phone, previousNight, watch, afterWaking], window: window))
        #expect(night.asleepMinutes == 4 * 60 + 30 + 90)
        #expect(night.bedAt == Self.at(7, 23, 30))
        #expect(night.wakeAt == Self.at(8, 6, 30))
    }

    @Test func noSleepInTheWindowGivesNoNight() throws {
        let window = try #require(HealthDays.sleepWindow(day: Self.at(8, 0), calendar: Self.calendar))
        #expect(HealthDays.night([DateInterval(start: Self.at(6, 23), end: Self.at(7, 7))], window: window) == nil)
    }
}
