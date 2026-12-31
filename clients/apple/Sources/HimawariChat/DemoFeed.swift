#if DEBUG
import Foundation
import HimawariCore

public enum DemoFeed: String, CaseIterable, Sendable {
    case nothing
    case redraw
    case words
    case step
    case progress
    case other
    case work

    static let runId = "run:feed"
    static let otherThreadId = "thread-device-0000000000000000000000000000feed"
    static let started = DemoChatFixtures.now.addingTimeInterval(-6)
}

public extension DemoChatFixtures {
    static func feedLoad() -> DemoChatState {
        var state = scrollLoad(.realistic)
        guard let detail = state.details[osakaThreadId], let question = detail.messages.last(where: { $0.role == .owner }) else { return state }
        let working = DemoRun.step(DemoFeed.runId, for: question.messageId, "正在查路线", icon: "train", since: DemoFeed.started)
        state.details[osakaThreadId] = ThreadDetail(thread: detail.thread, messages: Array(detail.messages.dropLast()), runs: Array(detail.runs.dropLast()) + [working.summary()], nextSequence: nil)
        state.executions[DemoFeed.runId] = [DemoFeed.record(0)]
        var reply = StreamingReply(runId: DemoFeed.runId)
        reply.apply(DemoFeed.chunk(0))
        state.streaming[osakaThreadId] = [reply]
        state.backgroundWork = backgroundWork().backgroundWork
        return state
    }
}

extension DemoFeed {
    static let phrase = "坐 9:30 的新干线，"

    static func chunk(_ index: Int) -> ExecutionText {
        let object: [String: Any] = ["threadId": DemoChatFixtures.osakaThreadId, "runId": runId, "itemId": "answer", "offset": index * phrase.utf16.count, "text": phrase]
        return try! JSONDecoder().decode(ExecutionText.self, from: JSONSerialization.data(withJSONObject: object))
    }

    static func record(_ index: Int) -> ExecutionRecord {
        ExecutionRecord(id: "\(runId)-\(index)", sequence: index + 1, itemId: "route-\(index)", kind: .tool, phase: .started, name: "route", occurredAt: started.addingTimeInterval(Double(index)), activity: "正在查第 \(index) 条路线", activityIcon: "train")
    }
}

public extension ChatStore {
    func demoFeed(_ feed: DemoFeed, _ index: Int) {
        let threadId = DemoChatFixtures.osakaThreadId
        switch feed {
        case .nothing, .redraw:
            break
        case .words:
            guard var reply = streaming[threadId]?.last else { return }
            reply.apply(DemoFeed.chunk(index))
            streaming[threadId] = [reply]
        case .step:
            executions[DemoFeed.runId, default: []].append(DemoFeed.record(index))
        case .progress:
            guard let detail = details[threadId], let run = detail.runs.last else { return }
            let moved = DemoChatFixtures.DemoRun.step(run.runId, for: run.progress?.forMessageId, "正在查第 \(index) 条路线", icon: "train", since: DemoFeed.started)
            details[threadId] = ThreadDetail(thread: detail.thread, messages: detail.messages, runs: detail.runs.dropLast() + [moved.summary(revision: index + 1)], nextSequence: detail.nextSequence)
        case .other:
            guard let detail = details[threadId] else { return }
            details[DemoFeed.otherThreadId] = ThreadDetail(thread: detail.thread, messages: Array(detail.messages.prefix(index % detail.messages.count)), runs: [], nextSequence: nil)
        case .work:
            guard let work = backgroundWork else { return }
            backgroundWork = BackgroundWork(matters: index.isMultiple(of: 2) ? work.matters.reversed() : work.matters, rounds: work.rounds)
        }
    }
}
#endif
