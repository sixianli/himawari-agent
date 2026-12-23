import Foundation
import Testing
@testable import HimawariCore

@Suite struct ScreenTrialLedgerTests {
    private let start = Date(timeIntervalSince1970: 1_800_000_000)

    private func run(seconds: Int, skipping: Range<Int> = 0..<0, arrival: TimeInterval = 0.3) -> ScreenTrialLedger {
        var ledger = ScreenTrialLedger(startedAt: start)
        for second in 1...seconds where !skipping.contains(second) {
            ledger.tick(at: start.addingTimeInterval(TimeInterval(second)))
            ledger.sending(bytes: 200_000, width: 720, height: 1560, changed: true)
            ledger.arrived(after: arrival)
        }
        return ledger
    }

    @Test func tenMinutesWithoutAPauseAndEveryPictureInTimePasses() {
        var ledger = run(seconds: 600)
        ledger.end(.finished, at: start.addingTimeInterval(600))
        #expect(ledger.verdict == .passed)
        #expect(ledger.averageBytes == 200_000)
    }

    @Test func stoppingEarlyFailsWithTheTimeReached() {
        #expect(run(seconds: 240).verdict == .failed([.tooShort(240)]))
    }

    @Test func beingSuspendedInTheBackgroundShowsAsOnePause() {
        let ledger = run(seconds: 600, skipping: 100..<130)
        #expect(ledger.pauses == 1)
        #expect(ledger.verdict == .failed([.paused(31)]))
    }

    @Test func oneLatePictureFails() {
        var ledger = run(seconds: 600)
        ledger.sending(bytes: 1, width: 1, height: 1, changed: false)
        ledger.arrived(after: 1.2)
        #expect(ledger.verdict == .failed([.late(1)]))
    }

    @Test func aPictureThatNeverArrivesFailsAndKeepsItsReason() {
        var ledger = run(seconds: 600)
        ledger.sending(bytes: 1, width: 1, height: 1, changed: false)
        ledger.lost("HTTP 503")
        #expect(ledger.verdict == .failed([.lost(1)]))
        #expect(ledger.lostReasons == ["HTTP 503": 1])
    }

    @Test func aPictureSkippedBecauseEarlierOnesAreStuckCountsAsLostWithoutChangingTheAverageSize() {
        var ledger = run(seconds: 600)
        ledger.couldNotSend("stuck")
        #expect(ledger.verdict == .failed([.lost(1)]))
        #expect(ledger.averageBytes == 200_000)
    }

    @Test func runningWithoutASinglePictureIsNotAPass() {
        var ledger = ScreenTrialLedger(startedAt: start)
        for second in 1...600 { ledger.tick(at: start.addingTimeInterval(TimeInterval(second))) }
        #expect(ledger.verdict == .failed([.lost(0)]))
    }

    @Test func textIsReadOnlyInTheLastTwoMinutesSoItCannotSpoilTheFirstEight() {
        #expect(!run(seconds: 475).readsNextPicture)
        #expect(run(seconds: 480).readsNextPicture)
        #expect(!run(seconds: 481).readsNextPicture)
    }

    @Test func readingTimesNeverChangeTheVerdict() {
        var ledger = run(seconds: 600)
        ledger.read(in: 0.4)
        ledger.read(in: nil)
        #expect(ledger.verdict == .passed)
        #expect(ledger.reading(percentile: 50) == 0.4)
        #expect(ledger.readingFailures == 1)
    }

    @Test func percentilesUseTheNearestRank() {
        var ledger = ScreenTrialLedger(startedAt: start)
        #expect(ledger.arrival(percentile: 95) == nil)
        for hundredth in 1...100 { ledger.arrived(after: Double(hundredth) / 100) }
        #expect(ledger.arrival(percentile: 50) == 0.5)
        #expect(ledger.arrival(percentile: 95) == 0.95)
        #expect(ledger.arrival(percentile: 100) == 1)
    }

    @Test func aLedgerLeftOpenByAKilledAppKeepsItsLastTick() {
        var ledger = run(seconds: 90)
        ledger.end(.neverClosed, at: start.addingTimeInterval(5000))
        #expect(ledger.seconds == 90)
        #expect(ledger.ending == .neverClosed)
        #expect(ledger.longestGap == 1)
    }

    @Test func nothingChangesAfterTheEnd() {
        var ledger = run(seconds: 10)
        ledger.end(.stoppedBySystem, at: start.addingTimeInterval(11), detail: "SCStreamErrorDomain -3821")
        ledger.tick(at: start.addingTimeInterval(500))
        ledger.end(.finished, at: start.addingTimeInterval(500))
        #expect(ledger.seconds == 11)
        #expect(ledger.endingDetail == "SCStreamErrorDomain -3821")
    }

    @Test func itSurvivesBeingSavedAndRead() throws {
        let ledger = run(seconds: 5)
        #expect(try JSONDecoder().decode(ScreenTrialLedger.self, from: JSONEncoder().encode(ledger)) == ledger)
    }
}
