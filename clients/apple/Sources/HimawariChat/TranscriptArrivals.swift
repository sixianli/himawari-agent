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
        let standIns = old.filter { $0 == ChatRow.streaming.id || $0.hasPrefix(ChatRow.captionPrefix) }
        return !standIns.isEmpty && !Set(standIns).isSubset(of: new)
    }
}
