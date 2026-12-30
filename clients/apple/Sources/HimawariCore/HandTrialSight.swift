import Foundation

public struct HandTrialPixels: Sendable {
    public let width: Int
    public let height: Int
    public let rgba: [UInt8]

    public init(width: Int, height: Int, rgba: [UInt8]) {
        self.width = width
        self.height = height
        self.rgba = rgba
    }
}

public struct HandTrialPoint: Codable, Equatable, Sendable {
    public let x: Double
    public let y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    public func distance(to other: HandTrialPoint) -> Double {
        ((x - other.x) * (x - other.x) + (y - other.y) * (y - other.y)).squareRoot()
    }
}

public enum HandTrialLayout {
    public static let anchorSize = 24.0
    public static let anchorInset = 8.0
    public static let markBits = 6
    public static let cellSize = 20.0
    public static let targetSize = 44.0
    public static let clearTop = 90.0
    public static let clearBottom = 90.0
    public static let clearEdge = 4.0
    public static var markLimit: Int { 1 << markBits }
    public static var anchorCentre: Double { anchorInset + anchorSize / 2 }

    public static func cellCentre(_ index: Int, pageWidth: Double) -> Double {
        let first = anchorCentre
        let last = pageWidth - anchorCentre
        return first + (last - first) * Double(index + 1) / Double(markBits + 2)
    }

    public static func cells(for mark: Int) -> [Bool] {
        let bits = (0..<markBits).map { mark >> $0 & 1 == 1 }
        return bits + [!bits.count(where: { $0 }).isMultiple(of: 2)]
    }
}

public struct HandTrialSight: Equatable, Sendable {
    public let mark: Int
    public let origin: HandTrialPoint
    public let scale: Double
    public let target: HandTrialPoint?

    public func onPicture(_ page: HandTrialPoint) -> HandTrialPoint {
        HandTrialPoint(x: origin.x + page.x * scale, y: origin.y + page.y * scale)
    }

    public static func read(_ pixels: HandTrialPixels, pageWidth: Double) -> HandTrialSight? {
        guard
            let left = centre(in: pixels, where: { $0 < 100 && $1 > 170 && $2 > 170 }),
            let right = centre(in: pixels, where: { $0 > 170 && $1 > 170 && $2 < 100 }),
            right.x > left.x, abs(right.y - left.y) < 8
        else { return nil }
        let scale = (right.x - left.x) / (pageWidth - 2 * HandTrialLayout.anchorCentre)
        let origin = HandTrialPoint(
            x: left.x - HandTrialLayout.anchorCentre * scale,
            y: left.y - HandTrialLayout.anchorCentre * scale
        )
        let cells = (0...HandTrialLayout.markBits).map { index in
            isDark(pixels, x: origin.x + HandTrialLayout.cellCentre(index, pageWidth: pageWidth) * scale, y: left.y)
        }
        let mark = cells.prefix(HandTrialLayout.markBits).enumerated().reduce(0) { $0 + ($1.element ? 1 << $1.offset : 0) }
        guard HandTrialLayout.cells(for: mark) == cells else { return nil }
        let target = centre(in: pixels, where: { $0 > 170 && $1 < 100 && $2 > 170 })
        return HandTrialSight(mark: mark, origin: origin, scale: scale, target: target)
    }

    public func allows(_ point: HandTrialPoint, pageWidth: Double, pageHeight: Double) -> Bool {
        let x = (point.x - origin.x) / scale
        let y = (point.y - origin.y) / scale
        return (HandTrialLayout.clearEdge...(pageWidth - HandTrialLayout.clearEdge)).contains(x)
            && (HandTrialLayout.clearTop...(pageHeight - HandTrialLayout.clearBottom)).contains(y)
    }

    public func pointer(before: HandTrialPixels, after: HandTrialPixels, pageWidth: Double, pageHeight: Double) -> HandTrialPoint? {
        guard before.width == after.width, before.height == after.height else { return nil }
        let corner = onPicture(HandTrialPoint(x: HandTrialLayout.clearEdge, y: HandTrialLayout.clearTop))
        let far = onPicture(HandTrialPoint(x: pageWidth - HandTrialLayout.clearEdge, y: pageHeight - HandTrialLayout.clearBottom))
        let left = max(0, Int(corner.x))
        let top = max(0, Int(corner.y))
        let right = min(after.width, Int(far.x))
        let bottom = min(after.height, Int(far.y))
        guard left < right, top < bottom else { return nil }
        var rows = [Int](repeating: 0, count: bottom - top)
        var columns = [Int](repeating: 0, count: right - left)
        before.rgba.withUnsafeBufferPointer { old in
            after.rgba.withUnsafeBufferPointer { new in
                for row in top..<bottom {
                    for column in left..<right {
                        let index = (row * after.width + column) * 4
                        let red = abs(Int(old[index]) - Int(new[index]))
                        let green = abs(Int(old[index + 1]) - Int(new[index + 1]))
                        let blue = abs(Int(old[index + 2]) - Int(new[index + 2]))
                        let change = max(red, green, blue)
                        guard change > Self.pointerContrast else { continue }
                        rows[row - top] += 1
                        columns[column - left] += 1
                    }
                }
            }
        }
        guard let down = Self.longestRange(rows), let across = Self.longestRange(columns) else { return nil }
        let height = Double(down.count) / scale
        let width = Double(across.count) / scale
        guard
            Self.pointerSizes.contains(height), Self.pointerSizes.contains(width), abs(height - width) <= Self.pointerSizes.lowerBound,
            down.lowerBound > 0, across.lowerBound > 0, down.upperBound < rows.count, across.upperBound < columns.count
        else { return nil }
        return HandTrialPoint(x: Double(left) + Self.middle(across), y: Double(top) + Self.middle(down))
    }

    private static let pointerContrast = 20
    private static let pointerSizes = 8.0...70.0

    private static func isDark(_ pixels: HandTrialPixels, x: Double, y: Double) -> Bool {
        let column = Int(x.rounded())
        let row = Int(y.rounded())
        var sum = 0
        var count = 0
        for near in max(0, row - 2)...max(0, min(pixels.height - 1, row + 2)) {
            for across in max(0, column - 2)...max(0, min(pixels.width - 1, column + 2)) {
                sum += Int(pixels.rgba[(near * pixels.width + across) * 4 + 1])
                count += 1
            }
        }
        return count > 0 && sum / count < 128
    }

    private static func centre(in pixels: HandTrialPixels, where matches: (UInt8, UInt8, UInt8) -> Bool) -> HandTrialPoint? {
        var rows = [Int](repeating: 0, count: pixels.height)
        var columns = [Int](repeating: 0, count: pixels.width)
        pixels.rgba.withUnsafeBufferPointer { bytes in
            var index = 0
            for row in 0..<pixels.height {
                for column in 0..<pixels.width {
                    if matches(bytes[index], bytes[index + 1], bytes[index + 2]) {
                        rows[row] += 1
                        columns[column] += 1
                    }
                    index += 4
                }
            }
        }
        guard let down = longestRange(rows), let across = longestRange(columns) else { return nil }
        return HandTrialPoint(x: middle(across), y: middle(down))
    }

    private static func middle(_ range: Range<Int>) -> Double { Double(range.lowerBound + range.upperBound - 1) / 2 }

    private static func longestRange(_ counts: [Int]) -> Range<Int>? {
        let enough = 6
        var best = 0..<0
        var start: Int?
        for index in 0...counts.count {
            if index < counts.count, counts[index] >= enough {
                start = start ?? index
            } else if let began = start {
                if index - began > best.count { best = began..<index }
                start = nil
            }
        }
        return best.count >= enough ? best : nil
    }
}
