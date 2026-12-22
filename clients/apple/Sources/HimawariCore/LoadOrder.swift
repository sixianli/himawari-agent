public struct LoadOrder: Sendable {
    private var last: [String: Int] = [:]
    private var taken: [String: Int] = [:]

    public init() {}

    public mutating func started(_ key: String) -> Int {
        let turn = (last[key] ?? 0) + 1
        last[key] = turn
        return turn
    }

    public mutating func accept(_ turn: Int, for key: String) -> Bool {
        guard turn > taken[key] ?? 0 else { return false }
        taken[key] = turn
        return true
    }
}
