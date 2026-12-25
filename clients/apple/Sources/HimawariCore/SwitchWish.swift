public struct SwitchWish: Sendable {
    private var wanted: Bool?

    public init() {}

    public var waiting: Bool { wanted != nil }

    public func shown(actual: Bool) -> Bool { wanted ?? actual }

    public mutating func ask(_ on: Bool) -> Bool {
        guard wanted == nil else { return false }
        wanted = on
        return true
    }

    public mutating func settle() { wanted = nil }
}
