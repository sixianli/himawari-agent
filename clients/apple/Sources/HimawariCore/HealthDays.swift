import Foundation

public struct HealthNight: Sendable, Equatable {
    public let asleepMinutes: Int
    public let bedAt: Date
    public let wakeAt: Date
}

public enum HealthDays {
    public static let sleepDayStartHour = -6
    public static let sleepDayEndHour = 18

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

    public static func key(_ day: Date, calendar: Calendar) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }
}
