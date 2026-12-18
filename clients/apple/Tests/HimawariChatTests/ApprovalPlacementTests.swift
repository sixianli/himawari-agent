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
        let placed = ChatRow.placingApprovals(in: rows, runs: ["run-inbox"])
        #expect(placed.map(\.id) == ["message:owner-1", "message:wps", "approvals:run-inbox", "message:owner-2"])
    }

    @Test func aCardForARunThatSaidNothingGoesLastAndNoPendingRunAddsNothing() throws {
        let rows: [ChatRow] = [.message(try message("wps", sequence: 1, role: "agent", runId: "run-inbox"))]
        #expect(ChatRow.placingApprovals(in: rows, runs: []).map(\.id) == ["message:wps"])
        #expect(ChatRow.placingApprovals(in: rows, runs: ["run-silent"]).map(\.id) == ["message:wps", "approvals:run-silent"])
    }
}
