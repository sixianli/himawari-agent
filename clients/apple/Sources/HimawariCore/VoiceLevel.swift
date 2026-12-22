import Foundation

public enum VoiceLevel {
    public static let quietest = -50.0
    public static let loudest = -10.0

    public static func share(decibels: Double) -> Double {
        guard decibels.isFinite else { return 0 }
        return min(1, max(0, (decibels - quietest) / (loudest - quietest)))
    }

    public static func lastFour(_ levels: [Double]) -> [Double] {
        Array(repeating: 0, count: max(0, 4 - levels.count)) + levels.suffix(4)
    }
}
