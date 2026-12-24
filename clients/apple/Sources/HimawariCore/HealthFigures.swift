import Foundation

public enum HealthAmount: Sendable, Hashable {
    case number(Double, unit: String)
    case named([String])
}

public struct HealthEntry: Sendable, Hashable, Identifiable {
    public let kind: String
    public let amount: HealthAmount
    public let names: [String]
    public let at: Date?

    public init(kind: String, amount: HealthAmount, names: [String] = [], at: Date? = nil) {
        self.kind = kind
        self.amount = amount
        self.names = names
        self.at = at
    }

    public var id: String { kind }

    public var number: Double? {
        if case let .number(value, _) = amount { return value }
        return nil
    }

    public var unit: String? {
        if case let .number(_, unit) = amount { return unit }
        return nil
    }
}

public struct HealthDay: Sendable, Hashable, Identifiable {
    public let day: String
    public let entries: [HealthEntry]

    public init(day: String, entries: [HealthEntry]) {
        self.day = day
        self.entries = entries.sorted { (HealthCatalog.positions[$0.kind] ?? .max) < (HealthCatalog.positions[$1.kind] ?? .max) }
    }

    public var id: String { day }

    public func entry(_ kind: String) -> HealthEntry? {
        entries.first { $0.kind == kind }
    }
}

public struct HealthSpan: Sendable, Hashable {
    public let start: Date
    public let end: Date
    public let value: Int

    public init(start: Date, end: Date, value: Int = 0) {
        self.start = start
        self.end = end
        self.value = value
    }
}

public enum HealthFigures {
    public static let minutes = "min"
    public static let times = "count"
    public static let score = "score"
    static let nothingHappened: Set<String> = ["notPresent", "idle", "none", "noChange"]
    static let longestListedNames = 3

    public static func days(ending now: Date, count: Int, calendar: Calendar) -> [DateInterval] {
        let today = calendar.startOfDay(for: now)
        return (0 ..< max(count, 1)).compactMap { ago in
            guard let start = calendar.date(byAdding: .day, value: -ago, to: today),
                  let end = calendar.date(byAdding: .day, value: 1, to: start) else { return nil }
            return DateInterval(start: start, end: end)
        }
    }

    public static func sleep(_ spans: [HealthSpan], day: Date, calendar: Calendar) -> HealthEntry? {
        guard let window = HealthDays.sleepWindow(day: day, calendar: calendar) else { return nil }
        let asleep = spans.filter { isAsleep($0.value) }.map { DateInterval(start: $0.start, end: max($0.start, $0.end)) }
        guard let night = HealthDays.night(asleep, window: window) else { return nil }
        return HealthEntry(kind: HealthCatalog.sleep, amount: .number(Double(night.asleepMinutes), unit: minutes), at: night.wakeAt)
    }

    public static func isAsleep(_ value: Int) -> Bool {
        HealthCatalog.kind(HealthCatalog.sleep)?.valueNames[value]?.hasPrefix("asleep") ?? false
    }

    public static func category(_ kind: HealthKind, spans: [HealthSpan], day: DateInterval) -> HealthEntry? {
        let names = kind.valueNames
        let happened = names.filter { !nothingHappened.contains($0.value) }
        let inside = spans
            .filter { touches($0, day) && !(names[$0.value].map(nothingHappened.contains) ?? false) }
            .sorted { $0.end < $1.end }
        guard let last = inside.last else { return nil }
        let at = min(last.end, day.end)
        if happened.count > 1 {
            return HealthEntry(kind: kind.id, amount: .named([names[last.value] ?? "unspecified"]), at: at)
        }
        let seconds = covered(inside, day)
        if seconds >= day.duration { return HealthEntry(kind: kind.id, amount: .named(["present"]), at: nil) }
        if seconds >= 60 * Double(inside.count) {
            return HealthEntry(kind: kind.id, amount: .number((seconds / 60).rounded(), unit: minutes), at: at)
        }
        return HealthEntry(kind: kind.id, amount: .number(Double(inside.count), unit: times), at: at)
    }

    public static func workouts(_ spans: [HealthSpan], day: DateInterval) -> HealthEntry? {
        let inside = spans.filter { $0.start >= day.start && $0.start < day.end }.sorted { $0.start < $1.start }
        guard let last = inside.last else { return nil }
        let seconds = inside.reduce(0) { $0 + max(0, $1.end.timeIntervalSince($1.start)) }
        var names: [String] = []
        for span in inside {
            let name = workoutName(span.value)
            if !names.contains(name) { names.append(name) }
        }
        return HealthEntry(kind: HealthCatalog.workout, amount: .number((seconds / 60).rounded(), unit: minutes), names: Array(names.prefix(longestListedNames)), at: last.end)
    }

    public static func workoutName(_ value: Int) -> String {
        HealthCatalog.workouts[value] ?? "other"
    }

    public static func counted(_ kind: String, times found: [Date], day: DateInterval) -> HealthEntry? {
        let inside = found.filter { $0 >= day.start && $0 < day.end }
        guard let last = inside.max() else { return nil }
        return HealthEntry(kind: kind, amount: .number(Double(inside.count), unit: times), at: last)
    }

    static func touches(_ span: HealthSpan, _ day: DateInterval) -> Bool {
        span.start < day.end && (span.end > day.start || span.start >= day.start)
    }

    static func covered(_ spans: [HealthSpan], _ day: DateInterval) -> TimeInterval {
        var total: TimeInterval = 0
        var reached = day.start
        for span in spans.sorted(by: { $0.start < $1.start }) {
            let start = max(span.start, reached)
            let end = min(span.end, day.end)
            guard end > start else { continue }
            total += end.timeIntervalSince(start)
            reached = end
        }
        return total
    }
}
