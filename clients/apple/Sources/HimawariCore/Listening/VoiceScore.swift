import Foundation

public enum VoiceScore {
    public static let maximum = 1000

    public static func clamp(_ value: Int) -> Int {
        min(max(value, 0), maximum)
    }

    public static func fromUnit(_ value: Double) -> Int {
        guard value.isFinite else { return 0 }
        return clamp(Int((value * Double(maximum)).rounded(.down)))
    }

    public static func loudness(dbfs: Double) -> Int {
        guard dbfs.isFinite else { return 0 }
        return clamp(Int(((dbfs + 100) * 10).rounded(.down)))
    }
}
