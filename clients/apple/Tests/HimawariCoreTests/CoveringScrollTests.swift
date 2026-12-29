@testable import HimawariCore
import Observation
import XCTest

@MainActor
final class CoveringScrollTests: XCTestCase {
    private final class Flag: @unchecked Sendable {
        var raised = false
    }

    func testShowsTheLatestWhenNothingScrollsOnTop() async throws {
        let scroll = CoveringScroll()
        let kept = KeptWhileCoveringScrolls<Int>()
        XCTAssertEqual(kept.show(scroll) { 1 }, 1)
        XCTAssertEqual(kept.show(scroll) { 2 }, 2)
    }

    func testKeepsWhatWasShownUntilThePageOnTopStops() async throws {
        let scroll = CoveringScroll()
        let kept = KeptWhileCoveringScrolls<Int>()
        _ = kept.show(scroll) { 1 }
        scroll.began("memory")
        var built = 0
        let shown = kept.show(scroll) { built += 1; return 2 }
        XCTAssertEqual(shown, 1)
        XCTAssertEqual(built, 0)
        scroll.ended("memory")
        XCTAssertEqual(kept.show(scroll) { 3 }, 3)
    }

    func testBuildsTheFirstTimeEvenUnderAScroll() async throws {
        let scroll = CoveringScroll()
        scroll.began("memory")
        XCTAssertEqual(KeptWhileCoveringScrolls<Int>().show(scroll) { 7 }, 7)
    }

    func testAHeldViewIsToldWhenTheScrollStops() async throws {
        let scroll = CoveringScroll()
        let kept = KeptWhileCoveringScrolls<Int>()
        _ = kept.show(scroll) { 1 }
        scroll.began("memory")
        let told = Flag()
        withObservationTracking { _ = kept.show(scroll) { 2 } } onChange: { told.raised = true }
        XCTAssertFalse(told.raised)
        scroll.ended("memory")
        XCTAssertTrue(told.raised)
    }

    func testWaitsForEveryPageThatIsScrolling() async throws {
        let scroll = CoveringScroll()
        scroll.began("memory")
        scroll.began("memory-item")
        scroll.ended("memory")
        XCTAssertTrue(scroll.holdsUntilReleased())
        scroll.ended("memory-item")
        XCTAssertFalse(scroll.holdsUntilReleased())
    }

    func testLetsGoByItselfWhenTheEndNeverArrives() async throws {
        let scroll = CoveringScroll(holdsAtMost: .milliseconds(20))
        scroll.began("memory")
        XCTAssertTrue(scroll.holdsUntilReleased())
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertFalse(scroll.holdsUntilReleased())
    }
}
