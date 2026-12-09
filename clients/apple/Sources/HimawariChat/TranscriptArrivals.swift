enum TranscriptArrivals {
    static func atTheEnd(from old: [String], to new: [String]) -> [Int]? {
        guard !old.isEmpty else { return nil }
        let kept = Set(new)
        let staying = old.filter(kept.contains)
        guard staying.count >= old.count - 1, Array(new.prefix(staying.count)) == staying else { return nil }
        let arriving = Array(staying.count..<new.count)
        return arriving.isEmpty ? nil : arriving
    }
}
