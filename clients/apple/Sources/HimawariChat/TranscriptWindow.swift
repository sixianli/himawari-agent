import Foundation

struct TranscriptWindow: Equatable {
    static let screensPerStep: CGFloat = 3

    var screenHeight: CGFloat
    var minRowHeight: CGFloat
    var steps = 0
    var reach = 0

    var rowsPerStep: Int {
        guard screenHeight > 0, minRowHeight > 0 else { return 1 }
        return max(1, Int((screenHeight * Self.screensPerStep / minRowHeight).rounded(.up)))
    }

    var rowLimit: Int {
        max(rowsPerStep * (steps + 1), reach > 0 ? reach + rowsPerStep : 0)
    }

    var stepsForMore: Int {
        rowLimit / rowsPerStep
    }
}
