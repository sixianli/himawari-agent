import Foundation

extension [ProcessStep] {
    private static var waitsForYou: String { "mobile.wait" }

    public var phoneLeftForYouAt: Date? { last { $0.motion == Self.waitsForYou }?.endedAt }
}

extension Date {
    public func isWhilePhoneWaits(since left: Date?) -> Bool {
        guard let left else { return false }
        return timeIntervalSince(left) < PhoneErrandLiveState.keptAfter
    }
}
