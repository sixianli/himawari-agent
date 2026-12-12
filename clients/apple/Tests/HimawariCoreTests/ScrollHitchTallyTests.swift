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

        XCTAssertEqual(samples.count, 1)
        XCTAssertEqual(samples.first?.screen, "chat")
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

    func testTheRatioIsHitchMillisecondsPerScrollingSecond() {
        let sample = ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start, scrollMs: 4000, hitchMs: 30)

        XCTAssertEqual(sample.hitchRatioMsPerS, 7.5)
        XCTAssertEqual(ScrollHitchSample(screen: "chat", periodStart: start, periodEnd: start, scrollMs: 0, hitchMs: 0).hitchRatioMsPerS, 0)
    }
}
