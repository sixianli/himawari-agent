import Foundation

public enum ServerTime {
    private static let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let whole = Date.ISO8601FormatStyle()

    public static func parse(_ value: String) -> Date? {
        (try? precise.parse(value)) ?? (try? whole.parse(value))
    }
}
