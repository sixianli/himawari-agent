import Foundation

public struct ScreenShades: Sendable, Equatable {
    public static let columns = 98
    static let differs = 10

    public let rows: Int
    let values: [UInt8]

    public var isUpright: Bool { rows > Self.columns }

    public init?(luma: UnsafeBufferPointer<UInt8>, width: Int, height: Int, bytesPerRow: Int, pixelStride: Int = 1) {
        let rows = width > 0 ? Int((Double(height) * Double(Self.columns) / Double(width)).rounded()) : 0
        guard width >= Self.columns, rows > 0, height >= rows, pixelStride > 0, bytesPerRow >= width * pixelStride,
              luma.count >= (height - 1) * bytesPerRow + width * pixelStride else { return nil }
        var values = [UInt8](repeating: 0, count: rows * Self.columns)
        for row in 0 ..< rows {
            let top = row * height / rows
            let bottom = (row + 1) * height / rows
            for column in 0 ..< Self.columns {
                let left = column * width / Self.columns
                let right = (column + 1) * width / Self.columns
                var sum = 0
                for y in top ..< bottom {
                    var at = y * bytesPerRow + left * pixelStride
                    for _ in left ..< right {
                        sum += Int(luma[at])
                        at += pixelStride
                    }
                }
                values[row * Self.columns + column] = UInt8(sum / ((bottom - top) * (right - left)))
            }
        }
        self.rows = rows
        self.values = values
    }

    func average(left: Double, top: Double, right: Double, bottom: Double) -> Int {
        func cells(_ from: Double, _ to: Double, of count: Int) -> Range<Int> {
            let first = min(max(Int(from * Double(count)), 0), count - 1)
            return first ..< min(max(Int(to * Double(count)), first + 1), count)
        }
        let across = cells(left, right, of: Self.columns)
        let down = cells(top, bottom, of: rows)
        var sum = 0
        for row in down { for column in across { sum += Int(values[row * Self.columns + column]) } }
        return sum / (across.count * down.count)
    }

    func moved(from earlier: ScreenShades, within band: Range<Int>) -> Int? {
        guard earlier.rows == rows else { return nil }
        let still = mismatches(with: earlier, shiftedBy: 0, within: band)
        guard still > Self.movingShare else { return nil }
        var best: (shift: Int, share: Double)?
        for distance in 1 ... band.count / 2 {
            for shift in [distance, -distance] {
                let found = mismatches(with: earlier, shiftedBy: shift, within: band)
                if found < min(Self.sameShare, still / 4, best?.share ?? 1) { best = (shift, found) }
            }
        }
        return best?.shift
    }

    private static let movingShare = 0.1
    private static let sameShare = 0.04

    private func mismatches(with earlier: ScreenShades, shiftedBy shift: Int, within band: Range<Int>) -> Double {
        let further = shift == 0 ? 0 : shift > 0 ? shift + 1 : shift - 1
        var wrong = 0
        var compared = 0
        for row in band where band.contains(row - shift) && band.contains(row - further) {
            let here = row * Self.columns
            let near = (row - shift) * Self.columns
            let far = (row - further) * Self.columns
            for column in 0 ..< Self.columns {
                compared += 1
                let shade = Int(values[here + column])
                let one = Int(earlier.values[near + column])
                let other = Int(earlier.values[far + column])
                if shade < min(one, other) - Self.differs || shade > max(one, other) + Self.differs { wrong += 1 }
            }
        }
        return compared == 0 ? 1 : Double(wrong) / Double(compared)
    }
}

public struct ScreenSpot: Sendable, Equatable {
    public let x: Double
    public let y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }
}

public struct ScreenBox: Sendable, Equatable {
    public let left: Double
    public let top: Double
    public let right: Double
    public let bottom: Double

    public init(left: Double, top: Double, right: Double, bottom: Double) {
        self.left = left
        self.top = top
        self.right = right
        self.bottom = bottom
    }

    func moved(x: Double, y: Double) -> ScreenBox? {
        let box = ScreenBox(left: max(0, left + x), top: max(0, top + y), right: min(1, right + x), bottom: min(1, bottom + y))
        return box.isReal ? box : nil
    }

    var isReal: Bool {
        [left, top, right, bottom].allSatisfy { $0.isFinite && (0 ... 1).contains($0) } && left < right && top < bottom
    }
}

public struct ScreenFace: Sendable, Equatable {
    public let width: Double
    public let height: Double
    public let untouchableTop: Double
    public let untouchableBottom: Double

    public init(width: Double, height: Double, untouchableTop: Double, untouchableBottom: Double) {
        self.width = width
        self.height = height
        self.untouchableTop = untouchableTop
        self.untouchableBottom = untouchableBottom
    }

    static let finger = 44.0

    func allows(_ spot: ScreenSpot) -> Bool {
        guard spot.x.isFinite, spot.y.isFinite, (0 ... 1).contains(spot.x), (0 ... 1).contains(spot.y) else { return false }
        let y = spot.y * height
        return y > untouchableTop && y < height - untouchableBottom
    }

    func distance(from spot: ScreenSpot, to box: ScreenBox) -> Double {
        let across = max(box.left - spot.x, 0, spot.x - box.right) * width
        let down = max(box.top - spot.y, 0, spot.y - box.bottom) * height
        return (across * across + down * down).squareRoot()
    }

    func distance(from one: ScreenSpot, to other: ScreenSpot) -> Double {
        let across = (one.x - other.x) * width
        let down = (one.y - other.y) * height
        return (across * across + down * down).squareRoot()
    }
}
