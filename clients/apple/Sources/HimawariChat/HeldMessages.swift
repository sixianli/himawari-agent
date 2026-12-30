import HimawariCore

enum HeldMessages {
    static let recentCount = 40

    static func recentStart(_ held: ThreadDetail?) -> Int {
        guard let first = held?.messages.suffix(recentCount).first else { return 0 }
        return max(0, first.sequence - 1)
    }

    static func changedWhatIsLeft(since held: ThreadDetail?, in fetched: ThreadDetail) -> Bool {
        guard let held else { return false }
        return removals(in: fetched) > removals(in: held)
    }

    private static func removals(in detail: ThreadDetail) -> Int {
        detail.thread.removalRevision ?? 0
    }

    static func keeping(_ held: ThreadDetail?, in fetched: ThreadDetail, after start: Int) -> ThreadDetail {
        guard let held, !changedWhatIsLeft(since: held, in: fetched) else { return fetched }
        guard removals(in: fetched) == removals(in: held) else { return held }
        let fetchedIds = Set(fetched.messages.map(\.messageId))
        let fetchedIsOlder = fetched.thread.revision < held.thread.revision
        let kept = held.messages.filter { !fetchedIds.contains($0.messageId) && (fetchedIsOlder || $0.sequence <= start) }
        let messages = kept.isEmpty ? fetched.messages : (fetched.messages + kept).sorted { $0.sequence < $1.sequence }
        return ThreadDetail(
            thread: fetchedIsOlder ? held.thread : fetched.thread,
            messages: messages,
            runs: runs(held: held.runs, fetched: fetched.runs, whole: start == 0, older: fetchedIsOlder),
            nextSequence: fetched.nextSequence
        )
    }

    private static func runs(held: [ThreadRunSummary], fetched: [ThreadRunSummary], whole: Bool, older: Bool) -> [ThreadRunSummary] {
        guard !older else { return held.updated(by: fetched) }
        let listed = Set(fetched.map(\.runId))
        let left = held.filter { listed.contains($0.runId) || (!whole && $0.hasEnded) }
        guard whole else { return left.updated(by: fetched) }
        let known = Dictionary(left.map { ($0.runId, $0) }, uniquingKeysWith: { _, last in last })
        return fetched.map { $0.following(known[$0.runId]) }
    }

    static func gone(from held: ThreadDetail?, in detail: ThreadDetail) -> [ThreadMessage] {
        let left = Set(detail.messages.map(\.messageId))
        return (held?.messages ?? []).filter { !left.contains($0.messageId) }
    }
}
