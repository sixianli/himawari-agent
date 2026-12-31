import Foundation

struct DrawnRow: Equatable {
    let id: String
    let height: CGFloat
}

extension CGFloat {
    func roundedUp(to scale: CGFloat) -> CGFloat {
        guard scale > 0 else { return self }
        return (self * scale - 0.01).rounded(.up) / scale
    }
}

struct HeldRow: Equatable {
    let id: String
    let top: CGFloat
}

struct TranscriptStack {
    static let guess: CGFloat = 80
    static let slack: CGFloat = 0.5

    private(set) var heights: [String: CGFloat] = [:]
    private(set) var order: [String] = []
    private(set) var frames: [CGRect] = []
    private var sure: Set<String> = []
    private var width: CGFloat = 0

    var contentHeight: CGFloat {
        frames.last?.maxY ?? 0
    }

    mutating func arrange(_ order: [String], width: CGFloat) {
        if width != self.width { doubtAll() }
        self.width = width
        self.order = order
        var top: CGFloat = 0
        frames = order.map { id in
            let frame = CGRect(x: 0, y: top, width: width, height: height(of: id))
            top = frame.maxY
            return frame
        }
    }

    func height(of id: String) -> CGFloat {
        max(1, heights[id] ?? Self.guess)
    }

    func differs(_ height: CGFloat, from id: String) -> Bool {
        guard sure.contains(id), let known = heights[id] else { return true }
        return abs(known - height) > Self.slack
    }

    func correction(for id: String, drawn: DrawnRow?) -> CGFloat? {
        guard let drawn, drawn.id == id, abs(height(of: id) - drawn.height) > Self.slack else { return nil }
        return drawn.height
    }

    mutating func measured(_ height: CGFloat, of id: String, visibleTop: CGFloat) -> CGFloat {
        let before = self.height(of: id)
        let firstTime = sure.insert(id).inserted
        heights[id] = height
        guard let index = order.firstIndex(of: id), frames.indices.contains(index) else { return 0 }
        let frame = frames[index]
        let growsAboveTheReader = frame.maxY <= visibleTop || (firstTime && frame.minY < visibleTop)
        return growsAboveTheReader ? self.height(of: id) - before : 0
    }

    func offset(holding row: HeldRow) -> CGFloat? {
        guard let index = order.firstIndex(of: row.id), frames.indices.contains(index) else { return nil }
        return frames[index].minY - row.top
    }

    mutating func handOver(_ rows: [String: String]) {
        for (old, new) in rows where heights[new] == nil { heights[new] = heights[old] }
    }

    mutating func doubtAll() {
        sure.removeAll()
    }

    func indices(in rect: CGRect) -> Range<Int> {
        let first = frames.firstIndex { $0.maxY > rect.minY } ?? frames.endIndex
        let end = frames[first...].firstIndex { $0.minY >= rect.maxY } ?? frames.endIndex
        return first..<end
    }
}
