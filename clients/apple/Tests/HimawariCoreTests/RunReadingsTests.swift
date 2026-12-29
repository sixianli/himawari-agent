import Foundation
@testable import HimawariCore
import Testing

@Suite struct RunReadingsTests {
    private func records(_ name: String = "web_search", last: Int = 3) -> [ExecutionRecord] {
        (0...last).map {
            ExecutionRecord(id: "r1-\($0)", sequence: $0, itemId: "tool-\($0)", kind: .tool, phase: .completed, name: name, occurredAt: Date(timeIntervalSince1970: 1_797_000_000), activity: "查新干线")
        }
    }

    private func place(_ records: [ExecutionRecord]?) -> UnsafePointer<ExecutionRecord>? {
        records?.withUnsafeBufferPointer(\.baseAddress)
    }

    @Test("I-117") func aRunReadAgainUnchangedIsComparedWithItsNewestCopySoItIsComparedInFullOnlyOnce() {
        var readings = RunReadings()
        let first = records()
        let again = records()
        #expect(place(first) != place(again))
        _ = readings.steps(of: "r1", records: first)
        _ = readings.steps(of: "r1", records: again)
        #expect(readings.worked == 1)
        #expect(place(readings.recordsHeld(for: "r1")) == place(again))
    }

    @Test func aRunThatGainsAStepIsReadAgain() {
        var readings = RunReadings()
        let before = readings.steps(of: "r1", records: records()).count
        #expect(readings.steps(of: "r1", records: records(last: 4)).count == before + 1)
        #expect(readings.worked == 2)
    }

    @Test func whetherARunShowedAPageFollowsItsNewestRecords() {
        var readings = RunReadings()
        for name in ["web_search", ProcessStep.browserToolName, "web_search"] {
            let made = records(name)
            let expected = !ProcessStep.inBrowser(made).isEmpty
            #expect(readings.showedAPage("r1", records: made) == expected)
            #expect(readings.showedAPage("r1", records: made) == expected)
        }
    }
}
