import Foundation
@testable import HimawariCore
import Observation
import Testing
@testable import HimawariChat

private final class Woke: @unchecked Sendable {
    var value = false
}

@MainActor
struct ObservedByKeyTests {
    private let shown = "shown"
    private let other = "other"

    private func detail(_ threadId: String, messages count: Int = 1, runs: [ThreadRunSummary] = []) throws -> ThreadDetail {
        let thread = try JSONDecoder().decode(ThreadSummary.self, from: Data(#"{"threadId":"\#(threadId)","revision":1,"removalRevision":0,"status":"active","titleRef":"title","answerLocale":"zh-CN","messageWatermark":1,"createdAt":"2026-12-31T00:00:00Z","updatedAt":"2026-12-31T00:00:00Z"}"#.utf8))
        let messages = (0..<count).map {
            ThreadMessage(messageId: "\(threadId)-m\($0)", sequence: $0 + 1, role: .owner, contentRef: "\(threadId)-text\($0)", status: .committed, turnId: nil, runId: nil, committedAt: "2026-12-31T00:00:00Z")
        }
        return ThreadDetail(thread: thread, messages: messages, runs: runs, nextSequence: nil)
    }

    private func store() throws -> ChatStore {
        var state = DemoChatState()
        state.details = [shown: try detail(shown), other: try detail(other)]
        return ChatStore.demo(state)
    }

    private func readTheShownChat(_ store: ChatStore) {
        _ = store.messages(in: shown)
        let page = store.rowPage(in: shown, approvals: ApprovalCards(), limit: 60)
        _ = store.rowModels(of: page.rows, in: shown, look: ChatRowLook(herWidth: 300, ownerWidth: 240))
        _ = store.isBusy(in: shown)
        _ = store.isAnswering(in: shown)
        _ = store.workingRun(in: shown)
        _ = store.streamingText(in: shown)
        _ = store.held[shown]
    }

    private func wakes(_ store: ChatStore, when change: () throws -> Void) rethrows -> Bool {
        let woke = Woke()
        withObservationTracking { readTheShownChat(store) } onChange: { woke.value = true }
        try change()
        return woke.value
    }

    @Test func nothingAboutAnotherChatWakesTheOneBeingRead() throws {
        let store = try store()
        #expect(try !wakes(store) { store.details[other] = try detail(other, messages: 2) })
        #expect(!wakes(store) { store.texts["\(other)-text0"] = "别的对话" })
        #expect(!wakes(store) { store.executions["run-of-other"] = [] })
        #expect(!wakes(store) { store.streaming[other] = [StreamingReply(runId: "run-of-other")] })
        #expect(!wakes(store) { store.held[other] = [] })
    }

    @Test func whatTheChatShowsStillWakesIt() throws {
        let store = try store()
        #expect(try wakes(store) { store.details[shown] = try detail(shown, messages: 2) })
        #expect(wakes(store) { store.texts["\(shown)-text0"] = "你好" })
        #expect(wakes(store) { store.held[shown] = [] })
    }

    @Test func aKeyReadBeforeItHasAValueWakesWhenItArrives() {
        let kept = ObservedByKey<String>()
        let woke = Woke()
        withObservationTracking { _ = kept["a"] } onChange: { woke.value = true }
        kept["b"] = "1"
        #expect(!woke.value)
        kept["a"] = "2"
        #expect(woke.value)
        #expect(kept.all == ["a": "2", "b": "1"])
    }

    @Test func replacingDropsWhatIsNoLongerThere() {
        let kept = ObservedByKey<Int>()
        kept["a"] = 1
        kept["b"] = 2
        kept.replace(with: ["b": 3])
        #expect(kept.all == ["b": 3])
    }

    @Test func aChatThatDidNotChangeIsNotCheckedAgainWhenAnotherDoes() throws {
        let store = try store()
        readTheShownChat(store)
        let checks = store.indexChecks
        store.details[other] = try detail(other, messages: 3)
        readTheShownChat(store)
        #expect(store.indexChecks == checks)
    }
}
