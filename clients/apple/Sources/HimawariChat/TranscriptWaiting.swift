import Foundation

enum TranscriptWaiting {
    static func firstDifference(from shown: [String], to next: [String], changed: Set<String>) -> Int? {
        for index in 0..<max(shown.count, next.count) {
            guard index < shown.count, index < next.count, shown[index] == next[index], !changed.contains(shown[index]) else { return index }
        }
        return nil
    }

    static func canWait(firstDifference: Int, nearThrough last: Int?) -> Bool {
        guard let last else { return false }
        return firstDifference > last
    }
}
