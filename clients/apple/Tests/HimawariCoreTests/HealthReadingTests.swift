import Foundation
import HimawariCore
import Testing

struct HealthReadingTests {
    let tokyo = TimeZone(identifier: "Asia/Tokyo")!

    func at(_ text: String) -> Date {
        DeviceActionTime.localDate(text, in: tokyo)!
    }

    @Test func rowsComeOutInTimeOrderWithLocalTimesAndEmptyHoursLeftOut() {
        let rows = HealthReading.entries(
            steps: [.init(start: at("2026-12-09T08:00"), value: 1200), .init(start: at("2026-12-09T03:00"), value: 0)],
            restingHeartRate: [.init(start: at("2026-12-09T00:00"), value: 58)],
            sleep: [.init(start: at("2026-12-08T23:40"), end: at("2026-12-09T01:10"), name: "core")],
            workouts: [.init(start: at("2026-12-09T07:00"), end: at("2026-12-09T07:30"), name: "running")],
            timeZone: tokyo
        )
        #expect(rows.map { $0["kind"]?.string } == ["sleep", "restingHeartRate", "workout", "steps"])
        #expect(rows[0]["start"]?.string == "2026-12-08T23:40")
        #expect(rows[0]["stage"]?.string == "core")
        #expect(rows[1]["bpm"] == .number(58))
        #expect(rows[2]["minutes"] == .number(30))
        #expect(rows[3]["hour"]?.string == "2026-12-09T08:00")
        #expect(rows[3]["count"] == .number(1200))
    }

    @Test func nothingReadGivesNoRows() {
        let rows = HealthReading.entries(
            steps: [.init(start: at("2026-12-09T08:00"), value: 0)],
            restingHeartRate: [],
            sleep: [.init(start: at("2026-12-09T01:00"), end: at("2026-12-09T01:00"), name: "awake")],
            workouts: [],
            timeZone: tokyo
        )
        #expect(rows.isEmpty)
    }
}
