import Foundation
import Testing
@testable import HimawariCore

@Suite struct LocationReadingTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let quick = LocationPatience(limit: .milliseconds(150))
    let longerThanTheTest = LocationPatience(limit: .seconds(3600))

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

    @Test(.timeLimit(.minutes(1))) func aFreshCloseReadingAnswersAtOnce() async {
        let (result, _) = await best([reading(3000), reading(40, age: 20), reading(5)], patience: longerThanTheTest)
        #expect(result == reading(40, age: 20))
    }

    @Test(.timeLimit(.minutes(1))) func whenNothingCloseArrivesTheBestSoFarIsTheAnswerInsteadOfNothing() async {
        let (result, took) = await best([reading(3000), reading(400), reading(900)])
        #expect(result == reading(400))
        #expect(took >= .milliseconds(100))
    }

    @Test func aFreshReadingBeatsAnOlderCloserOne() async {
        let (result, _) = await best([reading(10, age: 300), reading(800)])
        #expect(result == reading(800))
        let (older, _) = await best([reading(10, age: 300), reading(900, age: 200)])
        #expect(older == reading(900, age: 200))
    }

    @Test(.timeLimit(.minutes(1))) func approximateLocationDoesNotWaitForAPrecisionTheOwnerDidNotAllow() async {
        let (result, _) = await best([reading(4000)], precise: false, patience: longerThanTheTest)
        #expect(result == reading(4000))
    }

    @Test func anOldOrInvalidReadingIsNotPassedOffAsWhereTheOwnerIsNow() async {
        let (result, _) = await best([reading(10, age: 3600), reading(-1)])
        #expect(result == nil)
    }

    @Test(.timeLimit(.minutes(1))) func aClosedStreamAnswersWithoutWaitingForTheLimit() async {
        let (readings, updates) = AsyncStream.makeStream(of: LocationReading.self)
        updates.finish()
        #expect(await longerThanTheTest.best(from: readings, precise: true) == nil)
    }
}
