import Foundation

public enum HealthReading {
    public enum Step: String, Sendable, CaseIterable {
        case total, day, hour, sample

        public var component: Calendar.Component? {
            switch self {
            case .day: .day
            case .hour: .hour
            case .total, .sample: nil
            }
        }
    }

    public struct Bucket: Sendable, Equatable {
        public let start: Date
        public var sum: Double?
        public var average: Double?
        public var minimum: Double?
        public var maximum: Double?
        public var latest: Double?
        public var latestAt: Date?

        public init(start: Date, sum: Double? = nil, average: Double? = nil, minimum: Double? = nil, maximum: Double? = nil, latest: Double? = nil, latestAt: Date? = nil) {
            self.start = start
            self.sum = sum
            self.average = average
            self.minimum = minimum
            self.maximum = maximum
            self.latest = latest
            self.latestAt = latestAt
        }

        var isEmpty: Bool { sum == nil && average == nil && latest == nil }
    }

    public struct Sample: Sendable, Equatable {
        public let start: Date
        public let end: Date
        public let label: String?
        public let details: JSONObject

        public init(start: Date, end: Date, label: String? = nil, details: JSONObject = [:]) {
            self.start = start
            self.end = end
            self.label = label
            self.details = details
        }

        var seconds: TimeInterval { max(0, end.timeIntervalSince(start)) }
    }

    public static let smallestRowBytes = 48

    public static func rows(_ kind: String, unit: String, buckets: [Bucket], each step: Step, calendar: Calendar = .current) -> [JSONObject] {
        let time = localTime(calendar)
        return buckets.filter { !$0.isEmpty }.sorted { $0.start > $1.start }.map { bucket in
            var row: JSONObject = ["kind": .string(kind), "unit": .string(unit)]
            if step != .total { row["start"] = time(bucket.start) }
            let numbers: [(String, Double?)] = [("sum", bucket.sum), ("average", bucket.average), ("minimum", bucket.minimum), ("maximum", bucket.maximum), ("latest", bucket.latest)]
            for (name, value) in numbers {
                if let value { row[name] = .number(rounded(value)) }
            }
            if let at = bucket.latestAt { row["latestAt"] = time(at) }
            return row
        }
    }

    public static func rows(_ kind: String, samples: [Sample], each step: Step, from: Date, to: Date, calendar: Calendar = .current) -> [JSONObject] {
        let time = localTime(calendar)
        let newest = samples.sorted { ($0.start, $0.end) > ($1.start, $1.end) }
        guard step != .sample else {
            return newest.map { sample in
                var row: JSONObject = ["kind": .string(kind), "start": time(sample.start)]
                if sample.seconds > 0 { row["end"] = time(sample.end) }
                if sample.seconds >= 60 { row["minutes"] = .number((sample.seconds / 60).rounded()) }
                if let label = sample.label { row["label"] = .string(label) }
                return row.merging(sample.details) { own, _ in own }
            }
        }
        if kind == HealthCatalog.sleep, step != .hour { return nights(newest, each: step, from: from, to: to, calendar: calendar) }
        return spans(from: from, to: to, each: step, calendar: calendar).reversed().compactMap { span in
            let inside = newest.filter { $0.start < span.end && ($0.end > span.start || $0.start >= span.start) }
            guard let latest = inside.first else { return nil }
            var row: JSONObject = ["kind": .string(kind), "count": .number(Double(inside.count))]
            if step == .total { row["latestAt"] = time(latest.start) } else { row["start"] = time(span.start) }
            let seconds = inside.reduce(0) { $0 + max(0, min($1.end, span.end).timeIntervalSince(max($1.start, span.start))) }
            if seconds >= 60 { row["minutes"] = .number((seconds / 60).rounded()) }
            if let label = latest.label { row["label"] = .string(label) }
            return row
        }
    }

    static func nights(_ samples: [Sample], each step: Step, from: Date, to: Date, calendar: Calendar) -> [JSONObject] {
        let time = localTime(calendar)
        let windows: [DateInterval] = step == .day
            ? spans(from: from, to: to, each: .day, calendar: calendar).compactMap { HealthDays.sleepWindow(day: $0.start, calendar: calendar) }
            : [DateInterval(start: from, end: to)]
        return windows.reversed().compactMap { window in
            let inside = samples.filter { $0.end > window.start && $0.end <= window.end }
            let asleep = inside.filter { $0.label?.hasPrefix("asleep") ?? false }.map { DateInterval(start: $0.start, end: max($0.start, $0.end)) }
            guard let night = HealthDays.night(asleep, window: window) else { return nil }
            var row: JSONObject = [
                "kind": .string(HealthCatalog.sleep), "minutes": .number(Double(night.asleepMinutes)),
                "fellAsleepAt": time(night.bedAt), "wokeAt": time(night.wakeAt),
            ]
            if step == .day { row["start"] = time(calendar.startOfDay(for: window.end)) }
            return row
        }
    }

    public static func spans(from: Date, to: Date, each step: Step, calendar: Calendar) -> [DateInterval] {
        guard let component = step.component else { return [DateInterval(start: from, end: to)] }
        var spans: [DateInterval] = []
        var start = calendar.dateInterval(of: component, for: from)?.start ?? from
        while start < to, let end = calendar.date(byAdding: component, value: 1, to: start) {
            spans.append(DateInterval(start: start, end: end))
            start = end
        }
        return spans
    }

    public static func answer(_ rows: [JSONObject], readAt: Date, asked: [String]?, unknown: [String], cut: Bool = false, within limit: Int?, calendar: Calendar = .current) -> JSONObject {
        let found = Set(rows.compactMap { $0["kind"]?.string })
        var head: JSONObject = ["readAt": localTime(calendar)(readAt)]
        if let asked { head["empty"] = .array(asked.filter { !found.contains($0) && !unknown.contains($0) }.map(DeviceActionValue.string)) }
        if !unknown.isEmpty { head["unknownKinds"] = .array(unknown.map(DeviceActionValue.string)) }
        let room = limit.map { $0 - (DeviceActionListing.size(of: head) ?? 0) }
        var answer = DeviceActionListing.fit(rows, as: "entries", within: room).merging(head) { own, _ in own }
        if cut { answer["truncated"] = .bool(true) }
        return answer
    }

    public static func rounded(_ value: Double) -> Double {
        abs(value) >= 100 ? (value * 10).rounded() / 10 : (value * 1000).rounded() / 1000
    }

    public static func birthday(_ parts: DateComponents) -> String? {
        guard let year = parts.year else { return nil }
        guard let month = parts.month, let day = parts.day else { return String(year) }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    static func localTime(_ calendar: Calendar) -> (Date) -> DeviceActionValue {
        let zone = calendar.timeZone
        return { .string(DeviceActionTime.localText($0, in: zone)) }
    }
}
