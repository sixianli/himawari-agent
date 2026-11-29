import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct HeldMessagesTests {
    private func message(_ id: String, _ sequence: Int, status: MessageStatus = .committed) -> ThreadMessage {
        ThreadMessage(messageId: id, sequence: sequence, role: .owner, contentRef: "ref-\(id)", status: status, turnId: nil, runId: nil, committedAt: "2026-11-30T00:49:00Z")
    }

    private func summary() throws -> ThreadSummary {
        let json = #"{"threadId":"t","revision":1,"status":"active","titleRef":null,"pinOrder":null,"answerLocale":"zh-Hans","messageWatermark":3,"createdAt":"2026-11-30T00:00:00Z","updatedAt":"2026-11-30T00:00:00Z"}"#
        return try JSONDecoder().decode(ThreadSummary.self, from: Data(json.utf8))
    }

    @Test func aFreshFetchNeverDropsMessagesAlreadyHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [message("a", 1), message("b", 2), message("c", 3)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [message("c", 3)], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched).messages.map(\.messageId) == ["a", "b", "c"])
    }

    @Test func fetchedMessagesReplaceHeldOnesWithTheSameId() throws {
        let held = ThreadDetail(thread: try summary(), messages: [message("a", 1, status: .partial)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [message("a", 1)], runs: [], nextSequence: nil)
        let merged = HeldMessages.keeping(held, in: fetched)
        #expect(merged.messages.count == 1)
        #expect(merged.messages[0].status == .committed)
    }

    @Test func anEmptyFetchKeepsEverythingHeld() throws {
        let held = ThreadDetail(thread: try summary(), messages: [message("a", 1), message("b", 2)], runs: [], nextSequence: nil)
        let fetched = ThreadDetail(thread: try summary(), messages: [], runs: [], nextSequence: nil)
        #expect(HeldMessages.keeping(held, in: fetched).messages.count == 2)
    }
}
