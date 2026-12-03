import CoreGraphics

struct TranscriptWindow: Equatable {
    static let screensPerStep: CGFloat = 3

    var screenHeight: CGFloat
    var minRowHeight: CGFloat
    var steps = 0
    var showsAll = false

    var rowsPerStep: Int {
        guard screenHeight > 0, minRowHeight > 0 else { return 1 }
        return max(1, Int((screenHeight * Self.screensPerStep / minRowHeight).rounded(.up)))
    }

    func shown<Row>(_ rows: [Row]) -> ArraySlice<Row> {
        if showsAll { return rows[...] }
        return rows.suffix(rowsPerStep * (steps + 1))
    }

    func hidesRows(of count: Int) -> Bool {
        !showsAll && count > rowsPerStep * (steps + 1)
    }

    mutating func reset() {
        steps = 0
        showsAll = false
    }
}
