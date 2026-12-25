import HimawariCore
import XCTest

final class ScrollSignpostTests: XCTestCase {
    func testTheCategoryCarriesTheVersionTheBuildAndThePageThatScrolled() {
        let signpost = ScrollSignpost(appVersion: "0.1", appBuild: "519.2", screen: "done-actions")

        XCTAssertEqual(signpost.category, "0.1/519.2/done-actions")
        XCTAssertEqual(ScrollSignpost(category: signpost.category), signpost)
    }

    func testACategoryThatIsNotAScrollIsLeftOut() {
        for category in ["", "chat", "0.1/523", "0.1//chat", "0.1/523/", "0.1/523/chat/extra"] {
            XCTAssertNil(ScrollSignpost(category: category), category)
        }
    }

    func testScrollingTimeIsAddedUpFromTheMiddleOfEveryBucket() {
        XCTAssertEqual(ScrollDurationBucket.totalMs([]), 0)
        XCTAssertEqual(ScrollDurationBucket.totalMs([
            ScrollDurationBucket(shortestMs: 0, longestMs: 100, count: 3),
            ScrollDurationBucket(shortestMs: 1000, longestMs: 1100, count: 2),
        ]), 2250)
    }
}
