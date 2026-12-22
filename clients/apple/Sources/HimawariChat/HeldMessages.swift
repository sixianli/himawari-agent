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

    static func keeping(_ held: ThreadDetail?, in fetched: ThreadDetail) -> ThreadDetail {
        guard let held, !changedWhatIsLeft(since: held, in: fetched) else { return fetched }
        guard removals(in: fetched) == removals(in: held) else { return held }
        let fetchedIds = Set(fetched.messages.map(\.messageId))
        let kept = held.messages.filter { !fetchedIds.contains($0.messageId) }
        let messages = kept.isEmpty ? fetched.messages : (fetched.messages + kept).sorted { $0.sequence < $1.sequence }
        let fetchedIsOlder = fetched.thread.revision < held.thread.revision
        return ThreadDetail(
            thread: fetchedIsOlder ? held.thread : fetched.thread,
            messages: messages,
            runs: newestRuns(held: held.runs, fetched: fetched.runs, keepsMissing: fetchedIsOlder),
            nextSequence: fetched.nextSequence
        )
    }

    private static func newestRuns(held: [ThreadRunSummary], fetched: [ThreadRunSummary], keepsMissing: Bool) -> [ThreadRunSummary] {
        let known = Dictionary(held.map { ($0.runId, $0) }, uniquingKeysWith: { _, last in last })
        let newest = fetched.map { run in
            guard let kept = known[run.runId], kept.revision > run.revision else { return run }
            return kept
        }
        guard keepsMissing else { return newest }
        let listed = Set(fetched.map(\.runId))
        return newest + held.filter { !listed.contains($0.runId) }
    }

    static func gone(from held: ThreadDetail?, in detail: ThreadDetail) -> [ThreadMessage] {
        let left = Set(detail.messages.map(\.messageId))
        return (held?.messages ?? []).filter { !left.contains($0.messageId) }
    }
}
