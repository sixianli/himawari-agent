import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct ApprovalPlacementTests {
    private func message(_ id: String, sequence: Int, role: String, runId: String?) throws -> ThreadMessage {
        let run = runId.map { #","runId":"\#($0)""# } ?? ""
        let json = #"{"messageId":"\#(id)","sequence":\#(sequence),"role":"\#(role)","contentRef":"text:\#(id)","status":"committed","committedAt":"2026-12-15T09:11:00Z"\#(run)}"#
        return try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    @Test func aCardForAFinishedRunSitsRightUnderWhatThatRunSaid() throws {
        let rows: [ChatRow] = [
            .message(try message("owner-1", sequence: 1, role: "owner", runId: "run-own")),
            .message(try message("wps", sequence: 2, role: "agent", runId: "run-inbox")),
            .message(try message("owner-2", sequence: 3, role: "owner", runId: "run-later")),
        ]
        let placed = ChatRow.placingApprovals(in: rows, runs: ["run-inbox"], waitingRunsToo: true)
        #expect(placed.map(\.id) == ["message:owner-1", "message:wps", "approvals:run-inbox", "message:owner-2"])
    }

    @Test func aCardForARunThatSaidNothingGoesLastAndNoPendingRunAddsNothing() throws {
        let rows: [ChatRow] = [.message(try message("wps", sequence: 1, role: "agent", runId: "run-inbox"))]
        #expect(ChatRow.placingApprovals(in: rows, runs: [], waitingRunsToo: true).map(\.id) == ["message:wps"])
        #expect(ChatRow.placingApprovals(in: rows, runs: ["run-silent"], waitingRunsToo: true).map(\.id) == ["message:wps", "approvals:run-silent"])
    }

    private func process(_ line: ProcessLine) -> ChatRow {
        .process(runId: "run-login", line: line, failed: false, since: nil, resendable: false)
    }

    private var handOver: ProcessLine {
        let asked = ExecutionRecord(id: "h1", sequence: 1, itemId: "hand-over", kind: .tool, phase: .waiting, name: ProcessLine.browserToolName, occurredAt: Date(timeIntervalSince1970: 0), activity: "请你接手")
        return ProcessLine.make(records: [asked], runStatus: "awaiting_approval")
    }

    @Test func aWaitingRunKeepsItsCardInARowOfItsOwnSoTheLivePictureCannotRedrawTheButtons() {
        let placed = ChatRow.placingApprovals(in: [process(handOver)], runs: ["run-login"], waitingRunsToo: true)
        #expect(placed.map(\.id) == ["process:run-login", "approvals:run-login"])
    }

    @Test func aCardStaysInTheSameRowWhenItsRunStartsWaitingAndWhenThePendingListArrives() {
        let before = ChatRow.placingApprovals(in: [process(.thinking)], runs: ["run-login"], waitingRunsToo: true)
        let after = ChatRow.placingApprovals(in: [process(handOver)], runs: ["run-login"], waitingRunsToo: true)
        let listNotLoaded = ChatRow.placingApprovals(in: [process(handOver)], runs: [], waitingRunsToo: true)
        #expect(before.map(\.id) == ["process:run-login", "approvals:run-login"])
        #expect(after.map(\.id) == before.map(\.id))
        #expect(listNotLoaded.map(\.id) == before.map(\.id))
    }

    @Test func theCardSitsAsFarUnderTheWaitingLineAsWhenBothSharedOneRow() {
        let placed = ChatRow.placingApprovals(in: [process(handOver)], runs: [], waitingRunsToo: true)
        #expect(BubbleLayout.place(placed.map(\.entry))["approvals:run-login"]?.gapAbove == .underItsStep)
    }

    @Test func aWaitingRunGetsNoCardRowWhereTheChatCannotShowCards() {
        #expect(ChatRow.placingApprovals(in: [process(handOver)], runs: [], waitingRunsToo: false).map(\.id) == ["process:run-login"])
    }
}
