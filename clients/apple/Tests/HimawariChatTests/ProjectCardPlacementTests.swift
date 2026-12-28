import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@Suite struct ProjectCardPlacementTests {
    private func row(_ id: String, _ role: String, projects: [String]) throws -> ChatRow {
        let body = try JSONSerialization.data(withJSONObject: [
            "messageId": id, "sequence": 1, "role": role, "contentRef": "text:\(id)", "status": "committed",
            "committedAt": "2026-12-22T05:20:00.000Z", "projects": projects,
        ])
        return .message(try JSONDecoder().decode(ThreadMessage.self, from: body))
    }

    @Test func eachProjectHasOneCardUnderItsLatestAnswer() throws {
        let rows = try [
            row("a1", "agent", projects: ["ledger"]),
            row("o1", "owner", projects: []),
            row("a2", "agent", projects: ["map", "ledger"]),
            row("a3", "agent", projects: ["map"]),
            row("a4", "agent", projects: []),
        ]
        #expect(ChatRow.latestProjects(in: rows) == ["a2": ["ledger"], "a3": ["map"]])
    }

    @Test func aChatWithoutProjectsHasNoCard() throws {
        #expect(ChatRow.latestProjects(in: [try row("a1", "agent", projects: [])]).isEmpty)
    }

    @Test func aMessageFromAnOlderServerStillReads() throws {
        let body = Data(#"{"messageId":"a1","sequence":1,"role":"agent","contentRef":"text:a1","status":"committed","committedAt":"2026-12-22T05:20:00.000Z"}"#.utf8)
        #expect(try JSONDecoder().decode(ThreadMessage.self, from: body).projects.isEmpty)
    }
}
