import Foundation
import XCTest
@testable import HimawariCore

final class ReadAgainTests: XCTestCase {
    func testAReadThatFailsTwiceIsAskedForAgainWithLongerPauses() async {
        var reads = 0
        var pauses: [TimeInterval] = []
        let read = await ReadAgain.untilRead(pause: { pauses.append($0) }) {
            reads += 1
            return reads == 3
        }
        XCTAssertTrue(read)
        XCTAssertEqual(reads, 3)
        XCTAssertEqual(pauses, [1, 2])
    }

    func testAReadThatWorksIsNotAskedForAgain() async {
        var reads = 0
        let read = await ReadAgain.untilRead(pause: { _ in XCTFail("paused after a read that worked") }) {
            reads += 1
            return true
        }
        XCTAssertTrue(read)
        XCTAssertEqual(reads, 1)
    }

    func testAReadThatNeverWorksIsGivenUp() async {
        var reads = 0
        var pauses: [TimeInterval] = []
        let read = await ReadAgain.untilRead(pause: { pauses.append($0) }) {
            reads += 1
            return false
        }
        XCTAssertFalse(read)
        XCTAssertEqual(reads, 6)
        XCTAssertEqual(pauses, [1, 2, 4, 8, 16])
    }

    func testAPageThatIsClosedStopsAsking() async {
        let reading = Task {
            var reads = 0
            _ = await ReadAgain.untilRead(pause: { _ in withUnsafeCurrentTask { $0?.cancel() } }) {
                reads += 1
                return false
            }
            return reads
        }
        let reads = await reading.value
        XCTAssertEqual(reads, 1)
    }
}
