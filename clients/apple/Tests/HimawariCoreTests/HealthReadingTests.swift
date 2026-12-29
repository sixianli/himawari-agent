import Foundation
@testable import HimawariCore
import Testing

@Suite struct HealthReadingTests {
    static let calendar = HealthDaysTests.calendar

    func at(_ text: String) -> Date {
        DeviceActionTime.localDate(text, in: Self.calendar.timeZone)!
    }

    @Test func theCatalogNamesEveryKindOnceWithTheOnesPeopleLookAtFirst() {
        let ids = HealthCatalog.kinds.map(\.id)
        #expect(Set(ids).count == ids.count)
        #expect(ids.starts(with: HealthCatalog.shownFirst))
        #expect(ids.count == HealthCatalog.typed.count + HealthSpecialKind.allCases.count)
        for kind in HealthCatalog.kinds {
            if case .category = kind.shape { #expect(!kind.valueNames.isEmpty, "\(kind.id)") }
        }
        #expect(HealthCatalog.kind(HealthCatalog.sleep)?.valueNames[5] == "asleepREM")
        #expect(HealthFigures.workoutName(52) == "walking")
    }

    @Test func dailyNumbersKeepTheirUnitNewestFirstAndDropEmptyDays() {
        let rows = HealthReading.rows("stepCount", unit: "count", buckets: [
            .init(start: at("2026-12-08"), sum: 6120), .init(start: at("2026-12-09"), sum: 3482), .init(start: at("2026-12-07")),
        ], each: .day, calendar: Self.calendar)
        #expect(rows.map { $0["start"]?.string } == ["2026-12-09T00:00", "2026-12-08T00:00"])
        #expect(rows[0]["sum"] == .number(3482))
        #expect(rows[0]["unit"]?.string == "count")
        let total = HealthReading.rows("heartRate", unit: "count/min", buckets: [
            .init(start: at("2026-12-09"), average: 71.23456, minimum: 55, maximum: 120, latest: 72, latestAt: at("2026-12-09T11:55")),
        ], each: .total, calendar: Self.calendar)
        #expect(total[0]["start"] == nil)
        #expect(total[0]["average"] == .number(71.235))
        #expect(total[0]["latestAt"]?.string == "2026-12-09T11:55")
    }

    @Test func sleepIsOneNightPerDayYouWokeUpAndSamplesKeepTheStage() {
        let samples: [HealthReading.Sample] = [
            .init(start: at("2026-12-08T23:30"), end: at("2026-12-09T03:00"), label: "asleepCore"),
            .init(start: at("2026-12-09T03:00"), end: at("2026-12-09T03:20"), label: "awake"),
            .init(start: at("2026-12-09T03:20"), end: at("2026-12-09T07:12"), label: "asleepREM"),
        ]
        let night = HealthReading.rows(HealthCatalog.sleep, samples: samples, each: .day, from: at("2026-12-09"), to: at("2026-12-10"), calendar: Self.calendar)
        #expect(night.count == 1)
        #expect(night[0]["minutes"] == .number(442))
        #expect(night[0]["fellAsleepAt"]?.string == "2026-12-08T23:30")
        #expect(night[0]["wokeAt"]?.string == "2026-12-09T07:12")
        #expect(night[0]["start"]?.string == "2026-12-09T00:00")
        let each = HealthReading.rows(HealthCatalog.sleep, samples: samples, each: .sample, from: at("2026-12-08"), to: at("2026-12-10"), calendar: Self.calendar)
        #expect(each.map { $0["label"]?.string } == ["asleepREM", "awake", "asleepCore"])
    }

    @Test func workoutsAddUpPerBucketAndListTheirTypeOneByOne() {
        let samples: [HealthReading.Sample] = [
            .init(start: at("2026-12-09T07:00"), end: at("2026-12-09T07:24"), label: "walking"),
            .init(start: at("2026-12-09T18:00"), end: at("2026-12-09T18:30"), label: "running", details: ["activeEnergyBurned": .number(210)]),
        ]
        let total = HealthReading.rows("workout", samples: samples, each: .total, from: at("2026-12-09"), to: at("2026-12-10"), calendar: Self.calendar)
        #expect(total[0]["count"] == .number(2))
        #expect(total[0]["minutes"] == .number(54))
        #expect(total[0]["label"]?.string == "running")
        let hourly = HealthReading.rows("workout", samples: samples, each: .hour, from: at("2026-12-09T06:30"), to: at("2026-12-09T20:00"), calendar: Self.calendar)
        #expect(hourly.map { $0["start"]?.string } == ["2026-12-09T18:00", "2026-12-09T07:00"])
        let each = HealthReading.rows("workout", samples: samples, each: .sample, from: at("2026-12-09"), to: at("2026-12-10"), calendar: Self.calendar)
        #expect(each[0]["activeEnergyBurned"] == .number(210))
    }

    @Test func theAnswerSaysWhatWasAskedButNotFoundAndFitsTheLimit() {
        let rows = (0 ..< 50).map { HealthReading.rows("stepCount", unit: "count", buckets: [.init(start: at("2026-12-09").addingTimeInterval(Double($0) * 3600), sum: 10)], each: .hour, calendar: Self.calendar)[0] }
        let answer = HealthReading.answer(rows, readAt: at("2026-12-09T12:00"), asked: ["stepCount", "bodyMass", "madeUp"], unknown: ["madeUp"], within: 1200, calendar: Self.calendar)
        #expect(answer["readAt"]?.string == "2026-12-09T12:00")
        #expect(answer["empty"]?.strings == ["bodyMass"])
        #expect(answer["unknownKinds"]?.strings == ["madeUp"])
        #expect(answer["truncated"] == .bool(true))
        #expect((DeviceActionListing.size(of: ["done": .object(answer)]) ?? .max) <= 1200)
        let open = HealthReading.answer([], readAt: at("2026-12-09T12:00"), asked: nil, unknown: [], within: nil, calendar: Self.calendar)
        #expect(open["empty"] == nil)
        #expect(open["truncated"] == .bool(false))
    }
}
