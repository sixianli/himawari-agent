import Foundation

public struct ScrollSignpost: Equatable, Sendable {
    public let appVersion: String
    public let appBuild: String
    public let screen: String

    public init(appVersion: String, appBuild: String, screen: String) {
        self.appVersion = appVersion
        self.appBuild = appBuild
        self.screen = screen
    }

    public init?(category: String) {
        let parts = category.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, !parts.contains(where: \.isEmpty) else { return nil }
        self.init(appVersion: parts[0], appBuild: parts[1], screen: parts[2])
    }

    public var category: String { [appVersion, appBuild, screen].joined(separator: "/") }
}

public struct ScrollDurationBucket: Equatable, Sendable {
    public let shortestMs: Double
    public let longestMs: Double
    public let count: Int

    public init(shortestMs: Double, longestMs: Double, count: Int) {
        self.shortestMs = shortestMs
        self.longestMs = longestMs
        self.count = count
    }

    public static func totalMs(_ buckets: [ScrollDurationBucket]) -> Int {
        Int(buckets.reduce(0) { $0 + ($1.shortestMs + $1.longestMs) / 2 * Double($1.count) }.rounded())
    }
}
