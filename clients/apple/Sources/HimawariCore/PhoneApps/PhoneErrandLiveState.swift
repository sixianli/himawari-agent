import Foundation

public struct PhoneErrandLiveState: Codable, Hashable, Sendable {
    public let startedAt: Date

    public init(startedAt: Date) {
        self.startedAt = startedAt
    }
}
