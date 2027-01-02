import Foundation
import Observation

@MainActor
@Observable
public final class PhoneSharingChoice {
    private static let endsEachTime = "phone-sharing-ends-each-time.json"
    private static let lastEnd = "phone-sharing-last-end.json"

    @ObservationIgnored private let store: any LocalStore
    @ObservationIgnored public var turnedOff: (@MainActor () -> Void)?
    @ObservationIgnored private var lastEnded: EndedScreenSharing?
    private var changes = 0

    public init(store: any LocalStore) {
        self.store = store
    }

    public var staysOn: Bool {
        get {
            _ = changes
            return !store.contains(Self.endsEachTime)
        }
        set {
            try? store.write(Self.endsEachTime, newValue ? nil : Data("true".utf8))
            changes += 1
            if !newValue { turnedOff?() }
        }
    }

    public var ended: EndedScreenSharing? {
        get { lastEnded ?? store.read(Self.lastEnd).flatMap { try? JSONDecoder().decode(EndedScreenSharing.self, from: $0) } }
        set {
            lastEnded = newValue
            try? store.write(Self.lastEnd, newValue.flatMap { try? JSONEncoder().encode($0) })
        }
    }
}
