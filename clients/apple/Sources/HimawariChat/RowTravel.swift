import Foundation

struct RowTravel {
    private(set) var up: CGFloat = 0
    private(set) var down: CGFloat = 0
    private(set) var largestStep: CGFloat = 0
    private var last: CGFloat?

    mutating func saw(_ top: CGFloat) {
        defer { last = top }
        guard let last else { return }
        let moved = top - last
        if moved < 0 { up -= moved } else { down += moved }
        largestStep = max(largestStep, abs(moved))
    }
}
