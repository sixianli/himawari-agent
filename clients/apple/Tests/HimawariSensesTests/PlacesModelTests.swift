#if DEBUG
import Foundation
import HimawariCore
import Testing
@testable import HimawariSenses

@MainActor
struct PlacesModelTests {
    private let now = Date(timeIntervalSince1970: 1_794_463_200)

    private func places() -> PlacesModel { DemoSensesService.scene(.detail, now: now).model.places }

    private func shown(_ load: PlacesLoad) -> [DayPlace] {
        if case let .loaded(snapshot) = load { return snapshot.places }
        return []
    }

    @Test func todayAndTheEarlierDaysCountTheSamePlacesThatTheirPagesList() async throws {
        let places = places()
        await places.reload(nil)
        #expect(shown(places.today).count == 4)
        await places.loadPastDays()
        #expect(places.pastDays.map(\.places) == [2, 1, 1])
        for day in places.pastDays {
            await places.reload(day.day)
            #expect(shown(places.load(day.day)).count == day.places)
        }
    }

    @Test func aNewNameShowsWhereverThePlaceIsListedAndAnEmptyOneBringsTheMapNameBack() async throws {
        let places = places()
        await places.reload(nil)
        let station = try #require(shown(places.today).first)
        try await places.name(station, "  Office ", on: nil)
        #expect(shown(places.today).first?.name == "Office")
        #expect(shown(places.today).first?.renamed == true)
        try await places.name(station, " ", on: nil)
        #expect(shown(places.today).first?.name == station.name)
    }

    @Test func deletingTheOnlyPlaceOfADayTakesTheDayOffTheList() async throws {
        let places = places()
        await places.loadPastDays()
        let day = try #require(places.pastDays.dropFirst().first)
        await places.reload(day.day)
        try await places.delete(try #require(shown(places.load(day.day)).first), on: day.day)
        #expect(shown(places.load(day.day)).isEmpty)
        #expect(!places.pastDays.contains(day))
    }

    @Test func aFailedReadSaysSoAndASettledServerWithoutPlacesOffersNothing() async {
        let service = RecordingSensesService()
        let places = SensesModel(service: service, store: MemoryLocalStore()).places
        #expect(!places.canRead)
        #expect(!places.canName)
        await places.loadPastDays()
        #expect(places.pastDaysLoad == .failed)
    }
}

@MainActor
struct PlaceTextTests {
    private let tokyo = TimeZone(identifier: "Asia/Tokyo")!

    private func place(arrived: String?, departed: String?) throws -> DayPlace {
        let object: [String: Any] = [
            "recordIds": ["a"], "name": "Town", "renamed": false, "latitude": 35.0, "longitude": 139.0,
            "arrivedAt": arrived ?? NSNull(), "departedAt": departed ?? NSNull(),
        ]
        return try JSONDecoder().decode(DayPlace.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func note(_ place: DayPlace, isLast: Bool = false) -> String? {
        PlaceText.note(place, day: "2026-11-12", isLast: isLast, isToday: true, in: tokyo)
    }

    @Test func aMissingDepartureIsNamedExceptWhereTheOwnerMayStillBe() throws {
        let place = try place(arrived: "2026-11-12T01:00:00Z", departed: nil)
        #expect(note(place) == L.text("places.departureMissing"))
        #expect(note(place, isLast: true) == nil)
    }

    @Test func aStayFromTheDayBeforeIsMarkedEarlierAndSaysWhenItBegan() throws {
        let place = try place(arrived: "2026-11-11T13:00:00Z", departed: "2026-11-12T00:00:00Z")
        #expect(PlaceText.time(place, day: "2026-11-12", in: tokyo) == L.text("places.earlier"))
        let text = try #require(note(place))
        #expect(text.contains(L.format("places.stayed", SenseLines.duration(11 * 3_600))))
        #expect(text.contains(PlaceText.moment(try #require(place.arrived), in: tokyo)))
    }

    @Test func theRouteChoicesStayInsideWhatTheServerAcceptsAndKeepTheCurrentOne() throws {
        let json = #"{"key":"track","days":45,"defaultDays":90,"minDays":10,"maxDays":365}"#
        let setting = try JSONDecoder().decode(PerceptionRetentionSetting.self, from: Data(json.utf8))
        #expect(PlaceText.retentionChoices(setting) == [30, 45, 90, 180, 365])
    }
}
#endif
