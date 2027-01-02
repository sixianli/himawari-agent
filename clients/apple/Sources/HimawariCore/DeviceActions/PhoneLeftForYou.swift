import Foundation

extension [ProcessStep] {
    private static var operatesThePhone: String { "mobile.tap" }
    private static var waitsForYou: String { "mobile.wait" }

    public var phoneLeftForYouAt: Date? {
        let phone = last { $0.motion == Self.operatesThePhone || $0.motion == Self.waitsForYou }
        return phone?.motion == Self.waitsForYou ? phone?.endedAt : nil
    }
}

extension Date {
    public var phoneWaitEnds: Date { addingTimeInterval(PhoneErrandLiveState.keptAfter) }
}
