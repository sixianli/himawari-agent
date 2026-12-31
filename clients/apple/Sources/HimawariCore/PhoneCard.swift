import Foundation

public struct PhoneCard: Decodable, Sendable, Equatable {
    public struct Window: Decodable, Sendable, Equatable {
        public let date: String
        public let earliest: String
        public let latest: String

        public init(date: String, earliest: String, latest: String) {
            self.date = date
            self.earliest = earliest
            self.latest = latest
        }
    }

    public struct Agreement: Decodable, Sendable, Equatable {
        public let times: [Window]
        public let fewestPeople: Int
        public let mostPeople: Int
        public let mostYenPerPerson: Int?

        public init(times: [Window], fewestPeople: Int, mostPeople: Int, mostYenPerPerson: Int?) {
            self.times = times
            self.fewestPeople = fewestPeople
            self.mostPeople = mostPeople
            self.mostYenPerPerson = mostYenPerPerson
        }
    }

    public struct Opening: Decodable, Sendable, Equatable {
        public let words: String
        public let meaning: String

        public init(words: String, meaning: String) {
            self.words = words
            self.meaning = meaning
        }
    }

    public let callId: String
    public let revision: Int
    public let shop: String
    public let number: String
    public let numberFrom: String
    public let purpose: String
    public let agreeTo: Agreement?
    public let onBehalfOf: String
    public let bookingName: String
    public let callbackNumber: String
    public let alsoTell: [PhoneCallRecord.Told]
    public let opening: Opening
    public let timeZone: String
    public let callAt: Date?
    public let callAtReason: String?
    public let tries: Int
    public let mostTries: Int
    public let retryAfterMinutes: Int
    public let mostYen: Int
    public let monthYen: Int
    public let mostYenAMonth: Int
    public let overMonth: Bool

    public static func decode(_ data: Data) throws -> PhoneCard { try phonePayload(data) }

    public var shopCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        if let zone = TimeZone(identifier: timeZone) { calendar.timeZone = zone }
        return calendar
    }
}

public struct PhoneCardChange: Sendable, Equatable {
    public let times: [PhoneCard.Window]?
    public let mostYenPerPerson: Int?
    public let alsoTell: [String]
    public let callAt: Date?
    public let tries: Int

    public init(times: [PhoneCard.Window]?, mostYenPerPerson: Int?, alsoTell: [String], callAt: Date?, tries: Int) {
        self.times = times
        self.mostYenPerPerson = mostYenPerPerson
        self.alsoTell = alsoTell
        self.callAt = callAt
        self.tries = tries
    }
}

public struct PhoneCardDraft: Sendable, Equatable {
    public struct Day: Sendable, Equatable, Identifiable {
        public let date: String
        public var earliest: Date
        public var latest: Date
        public let id: Int
    }

    public struct Telling: Sendable, Equatable, Identifiable {
        public let what: String
        public let value: String
        public var on: Bool
        public let id: Int
    }

    public var days: [Day]
    public var mostYenPerPerson: Int?
    public var telling: [Telling]
    public var callsNow: Bool
    public var callAt: Date
    public var tries: Int
    private let asksOnly: Bool
    private let calendar: Calendar

    public init(_ card: PhoneCard, now: Date) {
        let calendar = card.shopCalendar
        self.calendar = calendar
        asksOnly = card.agreeTo == nil
        days = (card.agreeTo?.times ?? []).enumerated().compactMap { index, window in
            guard let earliest = calendar.shopTime(window.date, window.earliest), let latest = calendar.shopTime(window.date, window.latest) else { return nil }
            return Day(date: window.date, earliest: earliest, latest: latest, id: index)
        }
        mostYenPerPerson = card.agreeTo?.mostYenPerPerson
        telling = card.alsoTell.enumerated().map { Telling(what: $1.what, value: $1.value, on: true, id: $0) }
        callsNow = card.callAt == nil
        callAt = max(card.callAt ?? now, now)
        tries = card.tries
    }

    public var change: PhoneCardChange? {
        guard days.allSatisfy({ $0.earliest <= $0.latest }), asksOnly || !days.isEmpty else { return nil }
        return PhoneCardChange(
            times: asksOnly ? nil : days.map { PhoneCard.Window(date: $0.date, earliest: calendar.shopClock($0.earliest), latest: calendar.shopClock($0.latest)) },
            mostYenPerPerson: asksOnly ? nil : mostYenPerPerson,
            alsoTell: telling.filter(\.on).map(\.what),
            callAt: callsNow ? nil : callAt,
            tries: tries
        )
    }
}

extension Calendar {
    public func shopTime(_ date: String, _ time: String) -> Date? {
        let day = date.split(separator: "-").compactMap { Int($0) }
        let clock = time.split(separator: ":").compactMap { Int($0) }
        guard day.count == 3, clock.count == 2 else { return nil }
        return self.date(from: DateComponents(year: day[0], month: day[1], day: day[2], hour: clock[0], minute: clock[1]))
    }

    func shopClock(_ time: Date) -> String {
        let parts = dateComponents([.hour, .minute], from: time)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}
