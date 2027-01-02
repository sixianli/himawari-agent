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

    private func working(_ text: String, revision: Int, activity: ProcessLine.Doing.Activity = .step) -> ThreadRunSummary {
        let doing = ProcessLine.Doing(activity: activity, text: text, icon: "train", startedAt: Date(timeIntervalSince1970: Double(revision)))
        return ThreadRunSummary(runId: "run", revision: revision, status: "running", progress: RoundProgress(messageId: "\(shown)-m0", forMessageId: "\(shown)-m0", receivedAt: .distantPast, line: .working(doing)))
    }

    private func step(_ index: Int, icon: String = "train") -> ExecutionRecord {
        ExecutionRecord(id: "step-\(index)", sequence: index, itemId: "step-\(index)", kind: .tool, phase: .started, name: "route", occurredAt: Date(timeIntervalSince1970: Double(index)), activity: "第 \(index) 步", activityIcon: icon)
    }

    private func readTheParts(_ store: ChatStore) {
        _ = store.isAnswering(in: shown)
        _ = store.isEmptyChat(shown)
        _ = store.canStop(in: shown)
        _ = store.workingRunId(in: shown)
        _ = store.newestState(in: shown)
        _ = store.newestMotion(in: shown)
        _ = store.roundsUnderWay(in: shown)
        _ = store.ongoingOutline(in: shown)
        _ = store.answers(ofRounds: [], in: shown)
        _ = store.messages(in: shown)
        _ = store.message("\(shown)-m0", in: shown)
        _ = store.status(ofRun: "run", in: shown)
        _ = store.pageToShow(in: shown, since: .distantPast)
    }

    private func wakesTheParts(_ store: ChatStore, when change: () throws -> Void) rethrows -> Bool {
        let woke = Woke()
        withObservationTracking { readTheParts(store) } onChange: { woke.value = true }
        try change()
        return woke.value
    }

    @Test func newWordsOfTheSameStepWakeOnlyTheList() throws {
        let store = try store()
        store.details[shown] = try detail(shown, runs: [working("第一条路线", revision: 1)])
        store.executions["run"] = [step(1)]
        #expect(try !wakesTheParts(store) { store.details[shown] = try detail(shown, runs: [working("第二条路线", revision: 2)]) })
        #expect(!wakesTheParts(store) { store.executions["run"] = [step(1), step(2)] })
        #expect(store.newestLine(in: shown) == working("第二条路线", revision: 2).progress?.line)
        #expect(try wakes(store) { store.details[shown] = try detail(shown, runs: [working("第三条路线", revision: 3)]) })
    }

    @Test func whoeverMakesTheStoreIsNotWokenByIt() throws {
        let woke = Woke()
        var state = DemoChatState()
        state.details = [shown: try detail(shown, runs: [working("第一条路线", revision: 1)])]
        state.executions = ["run": [step(1)]]
        let store = withObservationTracking { ChatStore.demo(state) } onChange: { woke.value = true }
        store.details[shown] = try detail(shown, messages: 2)
        store.executions["run"] = [step(1)]
        store.backgroundWork = BackgroundWork(matters: [])
        #expect(!woke.value)
    }

    @Test func whatThePartsShowStillWakesThem() throws {
        let store = try store()
        store.details[shown] = try detail(shown, runs: [working("第一条路线", revision: 1)])
        #expect(store.workingRunId(in: shown) == "run")
        #expect(try wakesTheParts(store) { store.details[shown] = try detail(shown, runs: [working("想一想", revision: 2, activity: .thinking)]) })
        #expect(try wakesTheParts(store) { store.details[shown] = try detail(shown, runs: [ThreadRunSummary(runId: "run", revision: 3, status: "completed")]) })
        #expect(!store.isAnswering(in: shown))
        #expect(store.roundsUnderWay(in: shown).isEmpty)
        #expect(try wakesTheParts(store) { store.details[shown] = try detail(shown, messages: 2) })
        #expect(store.messages(in: shown).count == 2)
        store.details[shown] = nil
        #expect(store.isEmptyChat(shown))
    }

    private func phoneLeft(at moment: Date) -> ExecutionRecord {
        ExecutionRecord(id: "phone", sequence: 1, itemId: "phone", kind: .tool, phase: .completed, name: "device_action", occurredAt: moment, activity: "用手机", activityIcon: "device-mobile", motion: "mobile.wait")
    }

    @Test(.timeLimit(.minutes(1))) func theRaisedHandGoesDownByItselfWhenThePhoneHasWaitedLongEnough() async throws {
        let store = try store()
        let (ends, end) = AsyncStream.makeStream(of: Date.self)
        let (goOn, passes) = AsyncStream.makeStream(of: Void.self)
        store.untilMoment = { moment in
            end.yield(moment)
            for await _ in goOn { return }
        }
        let left = Date()
        store.details[shown] = try detail(shown, runs: [ThreadRunSummary(runId: "run", revision: 3, status: "completed")])
        store.executions["run"] = [phoneLeft(at: left)]
        #expect(store.phoneWaitsForYou(in: shown))
        for await moment in ends {
            #expect(moment == left.phoneWaitEnds)
            break
        }
        await withCheckedContinuation { told in
            withObservationTracking { _ = store.phoneWaitsForYou(in: shown) } onChange: { told.resume() }
            passes.yield()
        }
        #expect(!store.phoneWaitsForYou(in: shown))
    }

    @Test func aPhoneThatWaitedLongAgoRaisesNoHand() throws {
        let store = try store()
        store.details[shown] = try detail(shown, runs: [ThreadRunSummary(runId: "run", revision: 3, status: "completed")])
        store.executions["run"] = [phoneLeft(at: Date().addingTimeInterval(-PhoneErrandLiveState.keptAfter - 1))]
        #expect(!store.phoneWaitsForYou(in: shown))
    }
}
