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

    @MainActor
    func testALateFrameSaysWhetherTheMainThreadWorkedOrOnlyWaited() async throws {
        var used = ProcessorTime(thread: 1, process: 5)
        let work = MainWork(uptime: { 0 }, processor: { used })
        let lastFrame = work.reading()

        used = ProcessorTime(thread: 1.003, process: 5.09)
        XCTAssertEqual(work.reading().since(lastFrame).label, "unmarked:cpu-3-of-90")

        let next = work.reading()
        work.note("page-view")
        used = ProcessorTime(thread: 1.063, process: 5.15)
        XCTAssertEqual(work.reading().since(next).label, "page-view:cpu-60-of-60")
    }

    @MainActor
    func testWithoutAReadingTheProcessorIsNotMentioned() async throws {
        let work = MainWork(uptime: { 0 }, processor: { nil })
        XCTAssertEqual(work.reading().since(work.reading()).label, "unmarked")
    }
}
