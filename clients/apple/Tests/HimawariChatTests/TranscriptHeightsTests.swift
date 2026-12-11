#if os(iOS)
import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct TranscriptHeightsTests {
    private func model(_ row: ChatRow, width: CGFloat = 300) -> ChatRowModel {
        ChatRowModel(row: row, text: nil, quote: nil, placement: ChatRow.lone, herWidth: width, ownerWidth: width, flashing: false, online: true, why: .none, recalled: [], hasSteps: false)
    }

    @Test func aRowWhoseLookIsFixedByItsModelIsMeasuredOnceForTheSameWidth() {
        let heights = TranscriptHeights()
        let finished = model(.process(runId: "run-1", line: .finished(steps: [], seconds: 3), failed: false, since: nil, resendable: false))
        heights.remember(48, of: "row-1", model: finished, width: 390)
        #expect(heights.height(of: "row-1", model: finished, width: 390) == 48)
        #expect(heights.height(of: "row-1", model: finished, width: 400) == nil)
        #expect(heights.height(of: "row-1", model: model(.process(runId: "run-1", line: .finished(steps: [], seconds: 4), failed: false, since: nil, resendable: false)), width: 390) == nil)
        heights.removeAll()
        #expect(heights.height(of: "row-1", model: finished, width: 390) == nil)
    }

    @Test func rowsThatGrowWithoutTheirModelChangingAreAlwaysMeasuredAgain() {
        let heights = TranscriptHeights()
        let running = ChatRow.process(runId: "run-2", line: .finished(steps: [], seconds: 3), failed: false, since: Date(timeIntervalSince1970: 0), resendable: false)
        for row in [ChatRow.streaming, .awaiting, running] {
            let growing = model(row)
            heights.remember(80, of: "row", model: growing, width: 390)
            #expect(heights.height(of: "row", model: growing, width: 390) == nil)
        }
    }

}
#endif
