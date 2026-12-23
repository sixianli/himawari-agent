import Foundation

struct WaitBudget {
    static let slowQuerySeconds: TimeInterval = 3

    let timeout: TimeInterval
    private(set) var excluded: TimeInterval = 0

    init(timeout: TimeInterval) {
        self.timeout = timeout
    }

    var allowed: TimeInterval {
        timeout + excluded
    }

    @discardableResult
    mutating func excludeIfStalled(_ querySeconds: TimeInterval) -> Bool {
        guard querySeconds > Self.slowQuerySeconds else { return false }
        excluded = min(timeout, excluded + querySeconds)
        return true
    }
}
