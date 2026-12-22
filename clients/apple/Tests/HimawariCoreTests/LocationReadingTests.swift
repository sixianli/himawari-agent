import Foundation
import Testing
@testable import HimawariCore

@Suite struct LocationReadingTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let quick = LocationPatience(limit: .milliseconds(150))

    func reading(_ accuracy: Double, age: TimeInterval = 0) -> LocationReading {
        LocationReading(latitude: 1, longitude: 2, accuracyMeters: accuracy, at: now.addingTimeInterval(-age))
    }

    func best(_ given: [LocationReading], precise: Bool = true, patience: LocationPatience? = nil) async -> (LocationReading?, Duration) {
        let (readings, updates) = AsyncStream.makeStream(of: LocationReading.self)
        for reading in given { updates.yield(reading) }
        let clock = ContinuousClock()
        let started = clock.now
        let result = await (patience ?? quick).best(from: readings, precise: precise, now: { [now] in now })
        return (result, clock.now - started)
    }

    @Test func aFreshCloseReadingAnswersAtOnce() async {
        let (result, took) = await best([reading(3000), reading(40, age: 20), reading(5)], patience: LocationPatience(limit: .seconds(30)))
        #expect(result == reading(40, age: 20))
        #expect(took < .seconds(5))
    }

    @Test func whenNothingCloseArrivesTheBestSoFarIsTheAnswerInsteadOfNothing() async {
        let (result, took) = await best([reading(3000), reading(400), reading(900)])
        #expect(result == reading(400))
        #expect(took >= .milliseconds(100))
        #expect(took < .seconds(5))
    }

    @Test func aFreshReadingBeatsAnOlderCloserOne() async {
        let (result, _) = await best([reading(10, age: 300), reading(800)])
        #expect(result == reading(800))
        let (older, _) = await best([reading(10, age: 300), reading(900, age: 200)])
        #expect(older == reading(900, age: 200))
    }

    @Test func approximateLocationDoesNotWaitForAPrecisionTheOwnerDidNotAllow() async {
        let (result, took) = await best([reading(4000)], precise: false, patience: LocationPatience(limit: .seconds(30)))
        #expect(result == reading(4000))
        #expect(took < .seconds(5))
    }

    @Test func anOldOrInvalidReadingIsNotPassedOffAsWhereTheOwnerIsNow() async {
        let (result, _) = await best([reading(10, age: 3600), reading(-1)])
        #expect(result == nil)
    }

    @Test func aClosedStreamAnswersWithoutWaitingForTheLimit() async {
        let (readings, updates) = AsyncStream.makeStream(of: LocationReading.self)
        updates.finish()
        #expect(await LocationPatience(limit: .seconds(30)).best(from: readings, precise: true) == nil)
    }
}
