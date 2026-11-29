import HimawariCore

enum TranscriptWindow {
    static let pageSize = 80

    static func newest<T>(_ items: [T], limit: Int) -> (shown: [T], hidden: Int) {
        let keep = max(limit, 0)
        guard items.count > keep else { return (items, 0) }
        return (Array(items.suffix(keep)), items.count - keep)
    }

    static func limit(reaching index: Int, of count: Int, current: Int) -> Int {
        let needed = count - index
        return max(current, needed)
    }

    static func keeping(_ held: ThreadDetail?, in fetched: ThreadDetail) -> ThreadDetail {
        guard let held else { return fetched }
        let fetchedIds = Set(fetched.messages.map(\.messageId))
        let kept = held.messages.filter { !fetchedIds.contains($0.messageId) }
        guard !kept.isEmpty else { return fetched }
        let all = (fetched.messages + kept).sorted { $0.sequence < $1.sequence }
        return ThreadDetail(thread: fetched.thread, messages: all, runs: fetched.runs, nextSequence: fetched.nextSequence)
    }
}
