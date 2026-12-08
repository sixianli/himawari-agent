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

    @Test func onlyDaysThatEndedAndSettledAreDue() {
        let due = HealthDays.due(next: nil, now: Self.at(8, 5), backfillDays: 3, settleHours: 6, calendar: Self.calendar)
        #expect(due == [Self.at(5, 0), Self.at(6, 0)])
        let later = HealthDays.due(next: nil, now: Self.at(8, 6), backfillDays: 3, settleHours: 6, calendar: Self.calendar)
        #expect(later == [Self.at(5, 0), Self.at(6, 0), Self.at(7, 0)])
    }

    @Test func dueDaysStartAfterTheLastKeptDayButNeverBeforeTheBackfillWindow() {
        let resumed = HealthDays.due(next: Self.at(7, 0), now: Self.at(8, 7), backfillDays: 3, settleHours: 6, calendar: Self.calendar)
        #expect(resumed == [Self.at(7, 0)])
        let stale = HealthDays.due(next: Self.at(1, 0), now: Self.at(8, 7), backfillDays: 2, settleHours: 6, calendar: Self.calendar)
        #expect(stale == [Self.at(6, 0), Self.at(7, 0)])
        let caughtUp = HealthDays.due(next: Self.at(8, 0), now: Self.at(8, 23), backfillDays: 2, settleHours: 6, calendar: Self.calendar)
        #expect(caughtUp.isEmpty)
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

    @Test func aDaySummaryWithNothingReadIsNotUploaded() {
        #expect(SenseObservations.healthDay(HealthDaySummary(noon: Self.at(8, 12))) == nil)
        let observation = SenseObservations.healthDay(HealthDaySummary(noon: Self.at(8, 12), steps: 8000, restingHeartRate: 58))
        #expect(observation?.type == "health.day")
        #expect(observation?.occurredAt == Self.at(8, 12))
        #expect(observation?.evidence["steps"] == .number(8000))
        #expect(observation?.evidence["asleepMinutes"] == nil)
        #expect(HealthDays.key(Self.at(8, 12), calendar: Self.calendar) == "2026-12-08")
    }
}
