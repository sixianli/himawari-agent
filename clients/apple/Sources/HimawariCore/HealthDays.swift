import Foundation

public struct HealthDaySummary: Sendable, Equatable {
    public let noon: Date
    public let asleepMinutes: Int?
    public let bedAt: Date?
    public let wakeAt: Date?
    public let steps: Int?
    public let restingHeartRate: Int?

    public init(noon: Date, asleepMinutes: Int? = nil, bedAt: Date? = nil, wakeAt: Date? = nil, steps: Int? = nil, restingHeartRate: Int? = nil) {
        self.noon = noon
        self.asleepMinutes = asleepMinutes
        self.bedAt = bedAt
        self.wakeAt = wakeAt
        self.steps = steps
        self.restingHeartRate = restingHeartRate
    }
}

public struct HealthNight: Sendable, Equatable {
    public let asleepMinutes: Int
    public let bedAt: Date
    public let wakeAt: Date
}

public enum HealthDays {
    public static let sleepDayStartHour = -6
    public static let sleepDayEndHour = 18

    public static func due(next: Date?, now: Date, backfillDays: Int, settleHours: Int, calendar: Calendar) -> [Date] {
        let today = calendar.startOfDay(for: now)
        guard let earliest = calendar.date(byAdding: .day, value: -max(backfillDays, 1), to: today) else { return [] }
        var day = max(next.map(calendar.startOfDay(for:)) ?? earliest, earliest)
        var days: [Date] = []
        while let end = calendar.date(byAdding: .day, value: 1, to: day),
              let settled = calendar.date(byAdding: .hour, value: settleHours, to: end),
              settled <= now {
            days.append(day)
            day = end
        }
        return days
    }

    public static func sleepWindow(day: Date, calendar: Calendar) -> DateInterval? {
        let start = calendar.startOfDay(for: day)
        guard let from = calendar.date(byAdding: .hour, value: sleepDayStartHour, to: start),
              let to = calendar.date(byAdding: .hour, value: sleepDayEndHour, to: start) else { return nil }
        return DateInterval(start: from, end: to)
    }

    public static func night(_ asleep: [DateInterval], window: DateInterval) -> HealthNight? {
        let inside = asleep
            .filter { $0.end > window.start && $0.end <= window.end && $0.duration > 0 }
            .sorted { $0.start < $1.start }
        var merged: [DateInterval] = []
        for interval in inside {
            if let last = merged.last, interval.start <= last.end {
                merged[merged.count - 1] = DateInterval(start: last.start, end: max(last.end, interval.end))
            } else {
                merged.append(interval)
            }
        }
        guard let first = merged.first, let last = merged.last else { return nil }
        let seconds = merged.reduce(0) { $0 + $1.duration }
        return HealthNight(asleepMinutes: Int((seconds / 60).rounded()), bedAt: first.start, wakeAt: last.end)
    }

    public static func noon(of day: Date, calendar: Calendar) -> Date {
        calendar.date(byAdding: .hour, value: 12, to: calendar.startOfDay(for: day)) ?? day
    }

    public static func key(_ day: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
