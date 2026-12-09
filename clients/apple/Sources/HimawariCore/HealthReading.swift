import Foundation

public enum HealthReading {
    public struct Hourly: Sendable, Equatable {
        public let start: Date
        public let value: Int

        public init(start: Date, value: Int) {
            self.start = start
            self.value = value
        }
    }

    public struct Span: Sendable, Equatable {
        public let start: Date
        public let end: Date
        public let name: String

        public init(start: Date, end: Date, name: String) {
            self.start = start
            self.end = end
            self.name = name
        }
    }

    public static func entries(steps: [Hourly], restingHeartRate: [Hourly], sleep: [Span], workouts: [Span], timeZone: TimeZone = .current) -> [JSONObject] {
        let time = { (date: Date) in DeviceActionValue.string(DeviceActionTime.localText(date, in: timeZone)) }
        var rows: [(Date, Int, JSONObject)] = []
        for hour in steps where hour.value > 0 {
            rows.append((hour.start, 0, ["kind": .string("steps"), "hour": time(hour.start), "count": .number(Double(hour.value))]))
        }
        for day in restingHeartRate where day.value > 0 {
            rows.append((day.start, 1, ["kind": .string("restingHeartRate"), "day": time(day.start), "bpm": .number(Double(day.value))]))
        }
        for segment in sleep where segment.end > segment.start {
            rows.append((segment.start, 2, ["kind": .string("sleep"), "start": time(segment.start), "end": time(segment.end), "stage": .string(segment.name)]))
        }
        for workout in workouts where workout.end > workout.start {
            let minutes = (workout.end.timeIntervalSince(workout.start) / 60).rounded()
            rows.append((workout.start, 3, ["kind": .string("workout"), "start": time(workout.start), "end": time(workout.end), "type": .string(workout.name), "minutes": .number(minutes)]))
        }
        return rows.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.map(\.2)
    }
}
