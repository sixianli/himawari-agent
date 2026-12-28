import Foundation
import Testing
@testable import HimawariCore

struct DayPlacesTests {
    private let tokyo = TimeZone(identifier: "Asia/Tokyo")!

    private func place(_ id: String, zone: String?, at arrived: String? = "2026-11-12T01:00:00.000Z", until departed: String? = nil) throws -> DayPlace {
        let object: [String: Any] = [
            "recordIds": [id], "name": id, "renamed": false, "latitude": 35.0, "longitude": 139.0, "accuracyMeters": 35.5,
            "arrivedAt": arrived ?? NSNull(), "departedAt": departed ?? NSNull(), "timeZone": zone ?? NSNull(),
        ]
        return try JSONDecoder().decode(DayPlace.self, from: JSONSerialization.data(withJSONObject: object))
    }

    @Test func aStayIsOnlyKnownWhenBothEndsWereRecorded() throws {
        let both = try place("a", zone: nil, until: "2026-11-12T01:30:00.000Z")
        let arrivalOnly = try place("a", zone: nil)
        let departureOnly = try place("a", zone: nil, at: nil, until: "2026-11-12T01:30:00.000Z")
        #expect(both.stayed == TimeInterval(1_800))
        #expect(arrivalOnly.stayed == nil)
        #expect(departureOnly.stayed == nil)
    }

    @Test func aDayInThePhonesOwnZoneNamesNoZone() throws {
        let groups = PlaceZoneGroup.grouped([try place("a", zone: "Asia/Tokyo"), try place("b", zone: nil)], found: [:], phone: tokyo)
        #expect(groups.count == 1)
        #expect(groups.first?.shown == false)
        #expect(groups.first?.places.map(\.id) == ["a", "b"])
    }

    @Test func aDayAcrossZonesIsSplitWhereTheClockChangesAndNamesEveryZone() throws {
        let groups = PlaceZoneGroup.grouped([
            try place("a", zone: "Asia/Tokyo"), try place("b", zone: "Asia/Tokyo"), try place("c", zone: "Asia/Taipei"),
        ], found: [:], phone: tokyo)
        #expect(groups.map(\.timeZone.identifier) == ["Asia/Tokyo", "Asia/Taipei"])
        #expect(groups.map(\.places.count) == [2, 1])
        #expect(groups.map(\.shown) == [true, true])
    }

    @Test func aZoneLookedUpOnThePhoneFillsInOnlyWhatWasNotRecorded() throws {
        let groups = PlaceZoneGroup.grouped(
            [try place("a", zone: "Asia/Tokyo"), try place("b", zone: nil)],
            found: ["a": "Asia/Taipei", "b": "Asia/Taipei"], phone: tokyo
        )
        #expect(groups.map(\.timeZone.identifier) == ["Asia/Tokyo", "Asia/Taipei"])
    }

    @Test func daysAreGroupedByMonthInTheOrderTheyCame() {
        let days = ["2026-12-02", "2026-12-01", "2026-11-30"].map { PlaceDay(day: $0, places: 1) }
        let months = PlaceMonth.grouped(days)
        #expect(months.map(\.month) == ["2026-12", "2026-11"])
        #expect(months.map(\.days.count) == [2, 1])
    }
}
