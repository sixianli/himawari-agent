import Foundation
import HimawariCore

enum PlaceText {
    static func name(_ place: DayPlace) -> String {
        place.name ?? L.text("row.place")
    }

    static func clock(_ date: Date, in zone: TimeZone) -> String {
        var style = Date.FormatStyle.dateTime.hour().minute()
        style.timeZone = zone
        return date.formatted(style)
    }

    static func moment(_ date: Date, in zone: TimeZone) -> String {
        var style = Date.FormatStyle.dateTime.month(.abbreviated).day().hour().minute()
        style.timeZone = zone
        return date.formatted(style)
    }

    static func startedEarlier(_ place: DayPlace, day: String, in zone: TimeZone) -> Bool {
        place.arrived.map { PerceptionTime.day($0, timeZone: zone) < day } ?? false
    }

    static func time(_ place: DayPlace, day: String, in zone: TimeZone) -> String {
        guard let arrived = place.arrived else { return L.text("places.unknownTime") }
        return startedEarlier(place, day: day, in: zone) ? L.text("places.earlier") : clock(arrived, in: zone)
    }

    static func note(_ place: DayPlace, day: String, isLast: Bool, isToday: Bool, in zone: TimeZone) -> String? {
        guard let arrived = place.arrived else {
            return place.departed.map { L.format("places.arrivalMissing", clock($0, in: zone)) }
        }
        var parts: [String] = []
        if startedEarlier(place, day: day, in: zone) { parts.append(L.format("places.since", moment(arrived, in: zone))) }
        if let stayed = place.stayed {
            parts.append(L.format("places.stayed", SenseLines.duration(stayed)))
        } else if !(isLast && isToday) {
            parts.append(L.text("places.departureMissing"))
        }
        return parts.isEmpty ? nil : parts.joined(separator: L.text("places.join"))
    }

    static func zone(_ zone: TimeZone) -> String {
        zone.localizedName(for: .shortGeneric, locale: .current) ?? zone.identifier
    }

    static func day(_ day: String) -> String {
        guard let date = PerceptionTime.noon(day) else { return day }
        var style = Date.FormatStyle.dateTime.month().day().weekday(.abbreviated)
        style.timeZone = TimeZone(identifier: "UTC") ?? .current
        return date.formatted(style)
    }

    static func month(_ month: String) -> String {
        guard let date = PerceptionTime.noon(month + "-01") else { return month }
        let utc = TimeZone(identifier: "UTC") ?? .current
        let thisYear = month.prefix(4) == PerceptionTime.day(Date(), timeZone: .current).prefix(4)
        var style = thisYear ? Date.FormatStyle.dateTime.month(.wide) : Date.FormatStyle.dateTime.year().month(.wide)
        style.timeZone = utc
        return date.formatted(style)
    }

    static func retentionChoices(_ setting: PerceptionRetentionSetting) -> [Int] {
        let usual = [7, 30, 90, 180, 365, 730, 1825].filter(setting.accepts)
        return Set(usual + [setting.days, setting.defaultDays]).sorted()
    }
}
