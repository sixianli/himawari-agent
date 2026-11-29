import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct TranscriptWindowTests {
    private func message(_ id: String, _ sequence: Int) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: .owner, contentRef: "ref-\(id)", status: .committed, turnId: nil, runId: nil, committedAt: "2026-11-30T00:49:00Z")
    }

    private func summary() throws -> ThreadSummary {
        let json = #"{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":3,"createdAt":"2026-11-30T00:00:00Z","updatedAt":"2026-11-30T00:00:00Z"}"#
        return try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
    }

    @Test func showsOnlyTheNewestAndCountsTheRest() {
        let result = TranscriptWindow.newest(Array(1...10), limit: 4)
        #expect(result.shown == [7, 8, 9, 10])
        #expect(result.hidden == 6)
    }

    @Test func shortListsAreShownWhole() {
        let result = TranscriptWindow.newest([1, 2, 3], limit: 80)
        #expect(result.shown == [1, 2, 3])
        #expect(result.hidden == 0)
    }

    @Test func jumpingToAnOlderRowWidensTheWindowToIncludeIt() {
        #expect(TranscriptWindow.limit(reaching: 2, of: 500, current: 80) == 498)
        #expect(TranscriptWindow.limit(reaching: 450, of: 500, current: 80) == 80)
    }

    @Test func aFreshFetchNeverDropsMessagesAlreadyHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [message("a", 1), message("b", 2), message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [message("c", 3)], runs: [], nextSequence: nil)
        let merged = TranscriptWindow.keeping(held, in: fetched)
        #expect(merged.messages.map(\.messageId) == ["a", "b", "c"])
    }

    @Test func fetchedMessagesReplaceHeldOnesWithTheSameId() throws {
        let partial = ThreadMessage(messageId: "a", sequence: 1, role: .agent, contentRef: "ref-a", status: .partial, turnId: nil, runId: nil, committedAt: "2026-11-30T00:49:00Z")
        let held = ThreadDetail(thread: try summary(), messages: [partial], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [message("a", 1)], runs: [], nextSequence: nil)
        let merged = TranscriptWindow.keeping(held, in: fetched)
        #expect(merged.messages.count == 1)
        #expect(merged.messages[0].status == .committed)
    }
}
