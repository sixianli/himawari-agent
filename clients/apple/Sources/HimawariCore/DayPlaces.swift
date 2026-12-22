import Foundation

public struct PlaceSpot: Codable, Sendable, Equatable {
    public let latitude: Double
    public let longitude: Double

    public init(latitude: Double, longitude: Double) {
        self.latitude = latitude
        self.longitude = longitude
    }
}

public struct DayPlace: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let recordIds: [String]
    public let name: String?
    public let renamed: Bool
    public let latitude: Double
    public let longitude: Double
    public let accuracyMeters: Double?
    public let arrivedAt: String?
    public let departedAt: String?
    public let timeZone: String?

    public var id: String { recordIds.first ?? "" }
    public var spot: PlaceSpot { PlaceSpot(latitude: latitude, longitude: longitude) }
    public var arrived: Date? { arrivedAt.flatMap(PerceptionTime.parse) }
    public var departed: Date? { departedAt.flatMap(PerceptionTime.parse) }

    public var stayed: TimeInterval? {
        guard let arrived, let departed, departed > arrived else { return nil }
        return departed.timeIntervalSince(arrived)
    }
}

public struct DayPlacesSnapshot: Codable, Sendable, Equatable {
    public let day: String
    public let places: [DayPlace]
    public let route: [PlaceSpot]
}

public struct PlaceDay: Codable, Sendable, Equatable, Identifiable {
    public let day: String
    public let places: Int
    public var id: String { day }
}

public struct PlaceDaysSnapshot: Codable, Sendable, Equatable {
    public let days: [PlaceDay]
    public let nextBefore: String?
}

public struct PlaceMonth: Sendable, Equatable, Identifiable {
    public let month: String
    public let days: [PlaceDay]
    public var id: String { month }

    public static func grouped(_ days: [PlaceDay]) -> [PlaceMonth] {
        var months: [PlaceMonth] = []
        for day in days {
            let month = String(day.day.prefix(7))
            if let last = months.last, last.month == month {
                months[months.count - 1] = PlaceMonth(month: month, days: last.days + [day])
            } else {
                months.append(PlaceMonth(month: month, days: [day]))
            }
        }
        return months
    }
}

public struct PlaceZoneGroup: Sendable, Equatable, Identifiable {
    public let timeZone: TimeZone
    public let shown: Bool
    public let places: [DayPlace]
    public var id: String { places.first?.id ?? "" }

    public static func grouped(_ places: [DayPlace], found: [String: String], phone: TimeZone) -> [PlaceZoneGroup] {
        let zones = places.map { place in
            (place.timeZone ?? found[place.id]).flatMap(TimeZone.init(identifier:)) ?? phone
        }
        let shown = zip(places, zones).contains { place, zone in
            let at = place.arrived ?? place.departed ?? Date()
            return zone.secondsFromGMT(for: at) != phone.secondsFromGMT(for: at)
        }
        var groups: [PlaceZoneGroup] = []
        for (place, zone) in zip(places, zones) {
            if let last = groups.last, last.timeZone.identifier == zone.identifier {
                groups[groups.count - 1] = PlaceZoneGroup(timeZone: zone, shown: shown, places: last.places + [place])
            } else {
                groups.append(PlaceZoneGroup(timeZone: zone, shown: shown, places: [place]))
            }
        }
        return groups
    }
}
