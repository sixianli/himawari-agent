import HimawariCore
import XCTest

final class MainWorkTests: XCTestCase {
    @MainActor
    func testWorkInsideOtherWorkIsCountedOnce() async throws {
        var now = 0.0
        let work = MainWork(uptime: { now })

        work.measure("older-rows") {
            now += 0.05
            work.measure("row-layout") { now += 0.02 }
            now += 0.01
        }

        XCTAssertEqual(work.totals.seconds["older-rows"] ?? 0, 0.06, accuracy: 0.0001)
        XCTAssertEqual(work.totals.seconds["row-layout"] ?? 0, 0.02, accuracy: 0.0001)
    }

    @MainActor
    func testOnlyWhatHappenedSinceTheLastFrameIsNamedHeaviestFirst() async throws {
        var now = 0.0
        let work = MainWork(uptime: { now })
        work.measure("chat-rows") { now += 1 }
        let lastFrame = work.totals

        work.measure("row-layout") { now += 0.012 }
        work.measure("older-rows") { now += 0.08 }
        work.note("read-memory")

        XCTAssertEqual(work.totals.since(lastFrame).label, "older-rows-80:row-layout-12:read-memory")
    }

    @MainActor
    func testAFrameWithNoMarkedWorkSaysSoInsteadOfGuessing() async throws {
        let work = MainWork(uptime: { 0 })
        XCTAssertEqual(work.totals.since(work.totals).label, "unmarked")
    }
}
