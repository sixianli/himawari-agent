import Foundation

enum DeveloperFormat {
    static func text(_ value: Double, _ format: String) -> String {
        switch format {
        case "percent": "\(Int((value * 100).rounded()))%"
        case "seconds": String(format: "%.1f", value / 1000)
        case "usd": String(format: "$%.2f", value / 1_000_000)
        case "tokens": M.developerTenThousands(Int((value / 10_000).rounded()))
        case "permille": "\(Int((value / 10).rounded()))%"
        case "bytes": ByteCountFormatter.string(fromByteCount: Int64(value.rounded()), countStyle: .memory)
        case "bytesPerSecond": M.developerPerSecond(ByteCountFormatter.string(fromByteCount: Int64(value.rounded()), countStyle: .memory))
        default: "\(Int(value.rounded()))"
        }
    }

    static func stamp(_ millis: Int64, in timeZone: TimeZone = .current) -> String {
        Date(millis: millis).formatted(
            Date.VerbatimFormatStyle(
                format: "\(month: .defaultDigits)-\(day: .twoDigits) \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)",
                locale: Locale(identifier: "en_US_POSIX"),
                timeZone: timeZone,
                calendar: Calendar(identifier: .gregorian)))
    }
}

extension Date {
    init(millis: Int64) {
        self.init(timeIntervalSince1970: TimeInterval(millis) / 1000)
    }
}

enum DeveloperNearest {
    static func index(of place: CGPoint, among places: [CGPoint?], within reach: CGFloat) -> Int? {
        var best: (index: Int, distance: CGFloat)?
        for (index, candidate) in places.enumerated() {
            guard let candidate else { continue }
            let distance: CGFloat = hypot(candidate.x - place.x, candidate.y - place.y)
            if distance <= reach, distance < best?.distance ?? .infinity { best = (index, distance) }
        }
        return best?.index
    }
}
