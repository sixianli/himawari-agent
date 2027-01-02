import Foundation

public final class PhoneErrandTimes: @unchecked Sendable {
    public enum Part: String, CaseIterable, Sendable {
        case wake
        case share
        case feel
        case start
        case words
        case cover
        case ask
        case hand
        case wait
    }

    private let lock = NSLock()
    private var spent: [Part: TimeInterval] = [:]

    public init() {}

    public func add(_ part: Part, _ seconds: TimeInterval) {
        lock.withLock { spent[part, default: 0] += max(0, seconds) }
    }

    public var milliseconds: [String: Int] {
        let spent = lock.withLock { self.spent }
        return Part.allCases.reduce(into: [:]) { $0[$1.rawValue] = Int(((spent[$1] ?? 0) * 1000).rounded()) }
    }
}
