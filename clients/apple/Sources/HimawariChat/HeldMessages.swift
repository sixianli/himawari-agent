import HimawariCore

enum HeldMessages {
    static func keeping(_ held: ThreadDetail?, in fetched: ThreadDetail) -> ThreadDetail {
        guard let held, fetched.thread.revision <= held.thread.revision else { return fetched }
        let fetchedIds = Set(fetched.messages.map(\.messageId))
        let kept = held.messages.filter { !fetchedIds.contains($0.messageId) }
        guard !kept.isEmpty else { return fetched }
        let all = (fetched.messages + kept).sorted { $0.sequence < $1.sequence }
        return ThreadDetail(thread: fetched.thread, messages: all, runs: fetched.runs, nextSequence: fetched.nextSequence)
    }

    static func gone(from held: ThreadDetail?, in detail: ThreadDetail) -> [ThreadMessage] {
        let left = Set(detail.messages.map(\.messageId))
        return (held?.messages ?? []).filter { !left.contains($0.messageId) }
    }
}
