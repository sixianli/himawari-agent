import Foundation
import HimawariCore
import XCTest

final class ScrollHitchTallyTests: XCTestCase {
    private let frame = 1.0 / 60
    private let start = Date(timeIntervalSince1970: 1_796_803_200)

    func testOnlyFramesLaterThanHalfAFrameCountAsHitchesAndOnlyTheLatePartIsCounted() {
        var tally = ScrollHitchTally()
        tally.frame(screen: "chat", interval: frame, expected: frame, at: start)
        tally.frame(screen: "chat", interval: frame * 1.4, expected: frame, at: start.addingTimeInterval(1))
        tally.frame(screen: "chat", interval: frame * 3, expected: frame, at: start.addingTimeInterval(2))

        let samples = tally.drain()

        XCTAssertEqual(samples.map(\.screen), ["chat", "chat:late:unmarked"])
        XCTAssertEqual(samples.first?.scrollMs, Int((frame * 5.4 * 1000).rounded()))
        XCTAssertEqual(samples.first?.hitchMs, Int((frame * 2 * 1000).rounded()))
        XCTAssertEqual(samples.first?.periodEnd, start.addingTimeInterval(2))
    }

    func testEachScreenKeepsItsOwnTotalsInTheOrderItWasFirstScrolledAndDrainingStartsOver() {
        var tally = ScrollHitchTally()
        tally.frame(screen: "model", interval: frame, expected: frame, at: start)
        tally.frame(screen: "chat", interval: frame * 2, expected: frame, at: start)
        tally.frame(screen: "model", interval: frame, expected: frame, at: start)

        XCTAssertEqual(tally.drain().map(\.screen), ["model", "chat"])
        XCTAssertTrue(tally.isEmpty)
        XCTAssertEqual(tally.drain(), [])
    }

    func testFramesWithoutAUsableIntervalAreIgnored() {
        var tally = ScrollHitchTally()
        tally.frame(screen: "chat", interval: 0, expected: frame, at: start)
        tally.frame(screen: "chat", interval: frame, expected: 0, at: start)

        XCTAssertTrue(tally.isEmpty)
    }

    private func hitches(shown: [Double], due: [Double]) -> Int {
        var pace = FramePace()
        var tally = ScrollHitchTally()
        for (shown, due) in zip(shown, due) {
            guard let frame = pace.tick(shown: shown, due: due) else { continue }
            tally.frame(screen: "chat", interval: frame.interval, expected: frame.promised, at: start.addingTimeInterval(shown))
        }
        return tally.drain().first?.hitchMs ?? -1
    }

    func testAScreenThatSpeedsUpWhileEveryFrameArrivesOnTimeHasNoHitch() {
        XCTAssertEqual(hitches(shown: [0, frame * 2, frame * 4, frame * 5, frame * 6], due: [frame * 2, frame * 4, frame * 5, frame * 6, frame * 7]), 0)
        XCTAssertEqual(hitches(shown: [0, frame, frame * 1.5, frame * 2], due: [frame, frame * 1.5, frame * 2, frame * 2.5]), 0)
    }

    func testAFrameThatArrivesLateIsAHitchEvenWhenTheScreenSlowsDownRightAfterIt() {
        XCTAssertEqual(hitches(shown: [0, frame * 2, frame * 4], due: [frame, frame * 4, frame * 6]), Int((frame * 1000).rounded()))
    }

    func testTheFirstFrameHasNothingToBeComparedWith() {
        var pace = FramePace()
        XCTAssertNil(pace.tick(shown: 5, due: 5 + frame))
        XCTAssertEqual(pace.tick(shown: 5 + frame, due: 5 + frame * 2)?.interval ?? 0, frame, accuracy: 0.000_001)
    }

    func testAScrollThatHitchedKeepsItsOwnTimeAndSmoothOnesAreAddedTogether() {
        var tally = ScrollHitchTally()
        func scroll(_ screen: String, at seconds: Double, hitch: Bool) {
            tally.frame(screen: screen, interval: 1, expected: 1, at: start.addingTimeInterval(seconds))
            tally.frame(screen: screen, interval: hitch ? 2 : 1, expected: 1, at: start.addingTimeInterval(seconds + (hitch ? 2 : 1)))
            tally.stopped(screen)
        }
        scroll("chat", at: 10, hitch: false)
        scroll("chat", at: 100, hitch: true)
        tally.stopped("chat")
        scroll("chat", at: 200, hitch: false)

        XCTAssertEqual(tally.drain(), [
            ScrollHitchSample(screen: "chat", periodStart: start.addingTimeInterval(99), periodEnd: start.addingTimeInterval(102), scrollMs: 3000, hitchMs: 1000),
            ScrollHitchSample(screen: "chat", periodStart: start.addingTimeInterval(9), periodEnd: start.addingTimeInterval(201), scrollMs: 4000, hitchMs: 0),
            ScrollHitchSample(screen: "chat:late:unmarked", periodStart: start.addingTimeInterval(100), periodEnd: start.addingTimeInterval(102), scrollMs: 2000, hitchMs: 1000),
        ])
        XCTAssertTrue(tally.isEmpty)
        XCTAssertEqual(tally.drain(), [])
    }

    func testTheRatioIsHitchMillisecondsPerScrollingSecond() {
        let sample = ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start, scrollMs: 4000, hitchMs: 30)

        XCTAssertEqual(sample.hitchRatioMsPerS, 7.5)
        XCTAssertEqual(ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start, scrollMs: 0, hitchMs: 0).hitchRatioMsPerS, 0)
    }

    func testAFrameThatIsClearlyLateIsAlsoReportedWithWhatTheAppWasDoing() {
        var tally = ScrollHitchTally()
        tally.frame(screen: "chat", interval: frame, expected: frame, at: start)
        tally.frame(screen: "chat", interval: 0.1, expected: frame, work: MainWorkTotals(seconds: ["older-rows": 0.08]), at: start.addingTimeInterval(1))

        let samples = tally.drain()

        XCTAssertEqual(samples.map(\.screen), ["chat", "chat:late:older-rows-80"])
        XCTAssertEqual(samples.last?.scrollMs, 100)
        XCTAssertEqual(samples.last?.hitchMs, 83)
        XCTAssertEqual(samples.last?.periodEnd, start.addingTimeInterval(1))
        XCTAssertEqual(tally.drain(), [])
    }

    func testASingleRefreshRateChangeIsNotReportedAsALateFrame() {
        var tally = ScrollHitchTally()
        tally.frame(screen: "chat", interval: frame + 0.0125, expected: frame, work: MainWorkTotals(seconds: ["row-layout": 0.002]), at: start)

        XCTAssertEqual(tally.drain().map(\.screen), ["chat"])
    }

    func testALateFrameWithManyLongNamesStillFitsWhatTheServerAccepts() {
        var tally = ScrollHitchTally()
        let long = String(repeating: "a", count: 60)
        tally.frame(screen: "chat", interval: 0.1, expected: frame, work: MainWorkTotals(notes: ["\(long)1": 1, "\(long)2": 1, "\(long)3": 1], processor: ProcessorTime(thread: 0.08, process: 0.09)), at: start)

        let named = tally.drain().last?.screen ?? ""

        XCTAssertEqual(named.count, 128)
        XCTAssertTrue(named.hasPrefix("chat:late:cpu-80-of-90:"))
    }
}
