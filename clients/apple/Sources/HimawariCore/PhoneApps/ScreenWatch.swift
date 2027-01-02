import Foundation

public protocol ScreenFrame: Sendable {
    var takenAt: TimeInterval { get }
    var shades: ScreenShades { get }
}

struct ScreenWatch {
    private static let anotherTurnAfter: TimeInterval = 0.4
    private static let restlessTurns = 3
    private static let smallestChange = 3
    private static let changedShare = 0.005
    private static let restlessTargetShare = 0.25
    private static let dragLasts: TimeInterval = 0.5
    private static let dragPauses: TimeInterval = 0.35
    private static let dragMoves = 3
    private static let dragCells = 10

    private(set) var newest: (any ScreenFrame)?
    private(set) var confirmedAt: TimeInterval = -.infinity
    private(set) var stirredAt: TimeInterval = -.infinity
    private var anchors: [UInt8] = []
    private var turns: [Int] = []
    private var lastTurn: [TimeInterval] = []
    private var lastChange: [TimeInterval] = []
    private var restless: [Bool] = []
    private var drag: (began: TimeInterval, latest: TimeInterval, moves: Int, cells: Int)?
    private let face: ScreenFace

    init(face: ScreenFace) {
        self.face = face
    }

    mutating func see(_ frame: any ScreenFrame) {
        guard frame.takenAt > newest?.takenAt ?? -.infinity else { return }
        let earlier = newest
        newest = frame
        confirmedAt = frame.takenAt
        guard let earlier, earlier.shades.rows == frame.shades.rows, !anchors.isEmpty else {
            stirredAt = frame.takenAt
            startOver()
            return
        }
        var stirred = 0
        for cell in watched(frame.shades) where abs(Int(anchors[cell]) - Int(frame.shades.values[cell])) > ScreenShades.differs {
            anchors[cell] = frame.shades.values[cell]
            lastChange[cell] = frame.takenAt
            if frame.takenAt - lastTurn[cell] >= Self.anotherTurnAfter {
                turns[cell] += 1
                lastTurn[cell] = frame.takenAt
                if turns[cell] >= Self.restlessTurns { restless[cell] = true }
            }
            if !restless[cell] { stirred += 1 }
        }
        if stirred >= Self.smallestChange { stirredAt = frame.takenAt }
        follow(frame, after: earlier)
    }

    mutating func confirm(at moment: TimeInterval) {
        guard newest != nil else { return }
        confirmedAt = max(confirmedAt, moment)
    }

    mutating func startOver() {
        guard let newest else { return }
        let count = newest.shades.values.count
        anchors = newest.shades.values
        turns = Array(repeating: 0, count: count)
        lastTurn = Array(repeating: -.infinity, count: count)
        lastChange = Array(repeating: -.infinity, count: count)
        restless = Array(repeating: false, count: count)
        drag = nil
    }

    var someoneDragged: Bool {
        guard let drag else { return false }
        return drag.latest - drag.began >= Self.dragLasts && drag.moves >= Self.dragMoves && abs(drag.cells) >= Self.dragCells
    }

    mutating func forgetDrag() { drag = nil }

    func looksDifferent(from picture: ScreenShades) -> Bool { changedShare(since: picture) > Self.changedShare }

    func changedShare(since picture: ScreenShades) -> Double {
        guard let now = newest?.shades, now.rows == picture.rows else { return 1 }
        return Double(changes(from: picture, to: now)) / Double(picture.values.count)
    }

    func somethingChanged(since picture: ScreenShades) -> Bool {
        guard let now = newest?.shades, now.rows == picture.rows else { return true }
        return changes(from: picture, to: now) >= Self.smallestChange
    }

    func targetChanged(at spot: ScreenSpot, since picture: ScreenShades, takenAt: TimeInterval) -> Bool {
        guard let now = newest?.shades, now.rows == picture.rows else { return true }
        var cells = 0
        var calm = 0
        var moving = 0
        for cell in around(spot, in: now) {
            cells += 1
            let differs = Self.differ(picture, now, cell)
            if restless[cell] {
                if differs || lastChange[cell] > takenAt { moving += 1 }
            } else if differs {
                calm += 1
            }
        }
        return cells == 0 || calm >= Self.smallestChange || Double(moving) >= Double(cells) * Self.restlessTargetShare
    }

    private func changes(from picture: ScreenShades, to now: ScreenShades) -> Int {
        watched(now).reduce(0) { $0 + (!restless[$1] && Self.differ(picture, now, $1) ? 1 : 0) }
    }

    private static func differ(_ one: ScreenShades, _ other: ScreenShades, _ cell: Int) -> Bool {
        abs(Int(one.values[cell]) - Int(other.values[cell])) > ScreenShades.differs
    }

    private func watched(_ shades: ScreenShades) -> Range<Int> {
        let covered = Int((face.untouchableTop / face.height * Double(shades.rows)).rounded(.up))
        return min(covered, shades.rows) * ScreenShades.columns ..< shades.values.count
    }

    private func around(_ spot: ScreenSpot, in shades: ScreenShades) -> [Int] {
        let across = ScreenFace.finger / face.width * Double(ScreenShades.columns)
        let down = ScreenFace.finger / face.height * Double(shades.rows)
        let column = spot.x * Double(ScreenShades.columns)
        let row = spot.y * Double(shades.rows)
        let columns = max(0, Int(column - across)) ..< min(ScreenShades.columns, Int(column + across) + 1)
        let rows = max(watched(shades).lowerBound / ScreenShades.columns, Int(row - down)) ..< min(shades.rows, Int(row + down) + 1)
        return rows.flatMap { row in columns.map { row * ScreenShades.columns + $0 } }
    }

    private mutating func follow(_ frame: any ScreenFrame, after earlier: any ScreenFrame) {
        let rows = frame.shades.rows
        guard let cells = frame.shades.moved(from: earlier.shades, within: rows / 4 ..< rows * 3 / 4) else {
            if let drag, frame.takenAt - drag.latest > Self.dragPauses, !someoneDragged { self.drag = nil }
            return
        }
        guard let going = drag, frame.takenAt - going.latest <= Self.dragPauses else {
            drag = (earlier.takenAt, frame.takenAt, 1, cells)
            return
        }
        drag = (going.began, frame.takenAt, going.moves + 1, going.cells + cells)
    }
}
