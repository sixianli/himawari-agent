import Foundation
import HimawariCore

enum HealthText {
    static let plainNumbers: Set<String> = [
        "bodyMassIndex", "appleSleepingBreathingDisturbances", "numberOfAlcoholicBeverages", "uvExposure", "nikeFuel",
    ]
    static let namedCounts = [HealthCatalog.steps: "steps", "flightsClimbed": "floors"]
    static let rowEntries = 2

    static func name(_ kind: String) -> String { word("kind.\(kind)") ?? kind }

    static func value(_ entry: HealthEntry) -> String {
        switch entry.amount {
        case let .named(names):
            let table = entry.kind == HealthSpecialKind.stateOfMind.rawValue ? "mood" : "value"
            return names.map { word("\(table).\($0)") ?? $0 }.joined(separator: L.text("delete.listSeparator"))
        case let .number(value, unit):
            let amount = unit == HealthFigures.minutes ? SenseLines.duration(value * 60) : measured(value, unit: unit, kind: entry.kind)
            guard !entry.names.isEmpty else { return amount }
            let names = entry.names.map { word("workout.\($0)") ?? $0 }.joined(separator: L.text("delete.listSeparator"))
            return "\(names) \(amount)"
        }
    }

    static func measured(_ value: Double, unit: String, kind: String) -> String {
        String(format: template(unit, kind: kind), number(value))
    }

    static func unitName(_ unit: String, kind: String) -> String {
        String(format: template(unit, kind: kind), "").trimmingCharacters(in: .whitespaces)
    }

    static func template(_ unit: String, kind: String) -> String {
        if unit == HealthFigures.score || plainNumbers.contains(kind) { return "%@" }
        if unit == HealthFigures.times, let counted = namedCounts[kind] { return word("unit.\(counted)") ?? "%@" }
        let plain = unit.replacingOccurrences(of: "<[^>]*>", with: "", options: .regularExpression)
        return word("unit.\(plain)") ?? "%@ \(plain.replacingOccurrences(of: "%", with: "%%"))"
    }

    static func number(_ value: Double) -> String {
        let digits = abs(value) >= 100 ? 0 : abs(value) >= 10 ? 1 : 2
        return value.formatted(.number.precision(.fractionLength(0 ... digits)))
    }

    static func when(_ entry: HealthEntry, now: Date = Date()) -> String? {
        guard let at = entry.at else { return nil }
        let shown = moment(at, now: now)
        return entry.kind == HealthCatalog.sleep ? L.format("health.wokeAt", shown) : shown
    }

    static func moment(_ date: Date, now: Date = Date()) -> String {
        Calendar.current.isDate(date, inSameDayAs: now) ? SenseLines.time(date) : date.formatted(.dateTime.month().day().hour().minute())
    }

    static func moment(_ value: String) -> String? {
        PerceptionTime.parse(value).map { moment($0) }
    }

    static func day(_ day: String) -> String {
        guard let date = PerceptionTime.noon(day) else { return day }
        return date.formatted(utc(.dateTime.month().day().weekday()))
    }

    static func weekday(_ day: String) -> String {
        guard let date = PerceptionTime.noon(day) else { return day }
        return date.formatted(utc(.dateTime.weekday(.narrow)))
    }

    static func summary(_ day: HealthDay) -> String {
        day.entries.prefix(rowEntries).map { entry in
            switch entry.kind {
            case HealthCatalog.sleep: L.format("health.lineSleep", value(entry))
            case HealthCatalog.steps: value(entry)
            default: "\(name(entry.kind)) \(value(entry))"
            }
        }.joined(separator: " · ")
    }

    private static func utc(_ style: Date.FormatStyle) -> Date.FormatStyle {
        var style = style
        style.timeZone = TimeZone(identifier: "UTC") ?? .current
        return style
    }

    private static func word(_ key: String) -> String? {
        let found = Bundle.module.localizedString(forKey: key, value: "", table: "Health")
        return found.isEmpty || found == key ? nil : found
    }
}

struct HealthWeek: Equatable {
    struct Bar: Equatable, Identifiable {
        let day: String
        let value: Double?
        let text: String?

        var id: String { day }
    }

    static let length = 7
    static let minutesPerHour = 60.0

    let bars: [Bar]
    let unit: String
    let drawable: Bool

    init(kind: String, days: [HealthDay]) {
        let shown = days.prefix(Self.length).reversed().map { ($0.day, $0.entry(kind)) }
        let numbers = shown.compactMap { $0.1?.number }
        let unit = shown.compactMap { $0.1?.unit }.last
        let inHours = unit == HealthFigures.minutes && (numbers.max() ?? 0) >= Self.minutesPerHour
        drawable = !numbers.isEmpty
        self.unit = inHours ? L.text("health.hours") : unit.map { HealthText.unitName($0, kind: kind) } ?? ""
        bars = shown.map { day, entry in
            let value = entry?.number.map { inHours ? $0 / Self.minutesPerHour : $0 }
            return Bar(day: day, value: value, text: value.map(HealthText.number) ?? entry.map(HealthText.value))
        }
    }
}
