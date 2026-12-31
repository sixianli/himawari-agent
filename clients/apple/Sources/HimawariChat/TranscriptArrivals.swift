enum TranscriptArrivals {
    static func atTheEnd(from old: [String], to new: [String]) -> [Int]? {
        guard !old.isEmpty, !handsOverTheAnswer(from: old, to: new) else { return nil }
        let kept = Set(new)
        let staying = old.filter(kept.contains)
        guard staying.count >= old.count - 1, Array(new.prefix(staying.count)) == staying else { return nil }
        let arriving = Array(staying.count..<new.count)
        return arriving.isEmpty ? nil : arriving
    }

    static func handsOverTheAnswer(from old: [String], to new: [String]) -> Bool {
        !Set(old.filter { ChatRow.isStreaming($0) || $0.hasPrefix(ChatRow.captionPrefix) }).isSubset(of: new)
    }

    static func handedOver(from old: [String], to rows: [ChatRow]) -> [String: String] {
        let present = Set(rows.map(\.id))
        let before = Set(old)
        let ended = Set(old.filter { ChatRow.isStreaming($0) && !present.contains($0) })
        guard !ended.isEmpty else { return [:] }
        var taken: [String: String] = [:]
        for row in rows {
            guard case let .message(message) = row, message.role == .agent, let runId = message.runId, !before.contains(row.id) else { continue }
            let written = ChatRow.id(ofStreaming: runId)
            if ended.contains(written), taken[written] == nil { taken[written] = row.id }
        }
        return taken
    }
}
