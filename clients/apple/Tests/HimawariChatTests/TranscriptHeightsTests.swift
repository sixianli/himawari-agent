import Foundation
import HimawariCore
import SwiftUI
import Testing
@testable import HimawariChat

private struct CarriedView: @unchecked Sendable {
    let view: Any

    @concurrent func canBeCompared() async -> Bool {
        view is any Equatable
    }
}

@MainActor
struct TranscriptHeightsTests {
    private func model(_ row: ChatRow, width: CGFloat = 300) -> ChatRowModel {
        ChatRowModel(row: row, text: nil, quote: nil, placement: ChatRow.lone, herWidth: width, ownerWidth: width, flashing: false, online: true, hasSteps: false)
    }

    private func fit(_ width: CGFloat, _ size: String = "large", bold: Bool = false) -> TranscriptHeights.Fit {
        TranscriptHeights.Fit(width: width, textSize: size, boldText: bold)
    }

    @Test func aRowWhoseLookIsFixedByItsModelIsMeasuredOnceForTheSameWidth() {
        let heights = TranscriptHeights()
        let finished = model(.job(JobRow(messageId: "m-1", runId: "run-1", line: .done)))
        heights.remember(48, of: "row-1", model: finished, fit: fit(390))
        #expect(heights.height(of: "row-1", model: finished, fit: fit(390)) == 48)
        #expect(heights.height(of: "row-1", model: finished, fit: fit(400)) == nil)
        let pointing = model(.job(JobRow(messageId: "m-1", runId: "run-1", line: .working(ProcessLine.Doing(activity: .answering, startedAt: Date(timeIntervalSince1970: 0))), answeredBelow: .writing(runId: "run-1"))))
        heights.remember(30, of: "row-2", model: pointing, fit: fit(390))
        #expect(heights.height(of: "row-2", model: pointing, fit: fit(390)) == 30, "a line that only points to its answer is measured again each time")
        #expect(heights.height(of: "row-1", model: model(.job(JobRow(messageId: "m-1", runId: "run-1", line: .stopped))), fit: fit(390)) == nil)
        heights.removeAll()
        #expect(heights.height(of: "row-1", model: finished, fit: fit(390)) == nil)
    }

    @Test func rowsThatGrowWithoutTheirModelChangingAreAlwaysMeasuredAgain() {
        let heights = TranscriptHeights()
        let running = ProcessLine.working(ProcessLine.Doing(activity: .step, text: "正在查", startedAt: Date(timeIntervalSince1970: 0)))
        for row in [ChatRow.streaming(runId: "run-2"), .awaiting(messageId: "m-2"), .job(JobRow(messageId: "m-2", runId: "run-2", line: running)), .job(JobRow(messageId: "m-2", runId: "run-2", line: .queued)), .job(JobRow(messageId: "m-2", runId: "run-2", line: .waiting))] {
            let growing = model(row)
            heights.remember(80, of: "row", model: growing, fit: fit(390))
            #expect(heights.height(of: "row", model: growing, fit: fit(390)) == nil)
        }
    }

    @Test func aRememberedHeightIsNotReusedOnceTheTextSizeOrBoldTextChanges() {
        let heights = TranscriptHeights()
        let finished = model(.job(JobRow(messageId: "m-3", runId: "run-3", line: .done)))
        heights.remember(48, of: "row", model: finished, fit: fit(390))
        #expect(heights.height(of: "row", model: finished, fit: fit(390)) == 48)
        #expect(heights.height(of: "row", model: finished, fit: fit(390, "accessibility")) == nil)
        #expect(heights.height(of: "row", model: finished, fit: fit(390, bold: true)) == nil)
    }

    @Test func aRowCanBeComparedAwayFromTheMainThreadSoItIsNotRebuiltWithTheChat() async {
        let actions = ChatRowActions(
            menu: { _, _ in nil }, codeMenu: { _ in { _ in nil } }, copyCode: { _ in }, choose: { _ in nil }, jump: { _ in }, follow: { _ in }, jumpToQuote: { _ in }, retry: { _ in },
            tryAgain: nil, discard: { _ in }, showExecution: { _ in }, openFile: { _, _ in }, openFileChanges: nil,
            noteChanges: nil, openNote: nil, openApprovals: nil, approvalCard: nil, projectCard: nil, underMessage: nil, linkMentions: nil, browserPreview: nil, openSteps: { _ in },
            streamingBubble: { _, _, _, _ in AnyView(EmptyView()) }, captionBubble: nil, endSelect: {}, pick: nil, putBack: {}
        )
        let row = ChatRowView(model: model(.awaiting(messageId: "m-4")), actions: actions)
        #expect(await CarriedView(view: row).canBeCompared())
    }
}
