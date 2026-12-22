import Foundation

enum SystemDate {
    static let weekdayRange = 7

    static func day(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .autoupdatingCurrent) -> String {
        if let named = named(date, now: now, calendar: calendar, locale: locale, withTime: false) { return named }
        return date.formatted(style(date, now: now, calendar: calendar, locale: locale))
    }

    static func month(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .autoupdatingCurrent) -> String {
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month(.wide)
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? style : style.year())
    }

    static func dayAndTime(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .autoupdatingCurrent) -> String {
        if let named = named(date, now: now, calendar: calendar, locale: locale, withTime: true) { return named }
        var style = style(date, now: now, calendar: calendar, locale: locale)
        if abs(daysBetween(now, date, calendar)) < weekdayRange { style = style.weekday(.abbreviated) }
        return date.formatted(style.hour().minute())
    }

    private static func daysBetween(_ from: Date, _ to: Date, _ calendar: Calendar) -> Int {
        calendar.dateComponents([.day], from: calendar.startOfDay(for: from), to: calendar.startOfDay(for: to)).day ?? 0
    }

    private static func style(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> Date.FormatStyle {
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month(.abbreviated).day()
        return calendar.isDate(date, equalTo: now, toGranularity: .year) ? style : style.year()
    }

    private static func named(_ date: Date, now: Date, calendar: Calendar, locale: Locale, withTime: Bool) -> String? {
        guard abs(daysBetween(now, date, calendar)) <= 1 else { return nil }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.doesRelativeDateFormatting = true
        formatter.dateStyle = .medium
        formatter.timeStyle = withTime ? .short : .none
        let today = Date()
        let shifted = calendar.date(byAdding: .day, value: daysBetween(now, today, calendar), to: date) ?? date
        return formatter.string(from: shifted)
    }
}
