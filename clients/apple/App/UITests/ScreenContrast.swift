import CoreGraphics
import Foundation

struct ScreenPixels {
    private static let channels: [Double] = (0...255).map { value in
        let unit = Double(value) / 255
        return unit <= 0.03928 ? unit / 12.92 : pow((unit + 0.055) / 1.055, 2.4)
    }
    static let visibleContrast = 1.25
    static let smallestMark = 9
    static let patchSide: CGFloat = 8
    static let patchFill = 0.75
    static let widestLetterShare = 4
    static let patchRim: CGFloat = 1
    static let shadingContrast = 1.1
    static let outlineSides = 2
    static let outlineFill = 0.5
    static let dashSide: CGFloat = 6
    static let fewestDashes = 12
    static let dotShare = 0.3
    static let dotLikeness = 0.35

    let width: Int
    let height: Int
    let scale: CGFloat
    private let bytes: [UInt8]

    init?(_ image: CGImage, pointWidth: CGFloat) {
        guard pointWidth > 0, image.width > 0, image.height > 0 else { return nil }
        let width = image.width
        let height = image.height
        var drawnBytes = [UInt8](repeating: 0, count: width * height * 4)
        let drawn = drawnBytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: width,
                height: height,
                bitsPerComponent: 8,
                bytesPerRow: width * 4,
                space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drawn else { return nil }
        self.width = width
        self.height = height
        scale = CGFloat(width) / pointWidth
        bytes = drawnBytes
    }

    func weakestMark(in frame: CGRect, ignoringEdges: Bool) -> Double? {
        guard let area = area(of: frame) else { return nil }
        return withoutDashes(marks(in: area, ignoringEdges: ignoringEdges)).compactMap { mark -> Double? in
            guard isPatch(mark) else { return Self.strongest(mark.pixels, on: area.background, light: area.light) }
            let behind = Self.commonest(mark.pixels, light: area.light, shades: area.shades)
            let inside = inner(mark, of: area)
            guard inside.count(where: { Self.ratio(area.light[$0], behind) >= Self.visibleContrast }) >= Self.smallestMark else { return nil }
            return Self.strongest(inside, on: behind, light: area.light)
        }.min()
    }

    func weakestMark(inEveryOneOf frames: [CGRect]) -> Double? {
        let each = frames.map { weakestMark(in: $0, ignoringEdges: false) }
        return each.contains(nil) ? nil : each.compactMap { $0 }.min()
    }

    private func isPatch(_ mark: Mark) -> Bool {
        CGFloat(min(mark.width, mark.height)) >= Self.patchSide * scale
            && isSolid(mark)
    }

    private func isSolid(_ mark: Mark) -> Bool {
        Double(mark.pixels.count) >= Self.patchFill * Double(mark.width * mark.height)
    }

    private func inner(_ mark: Mark, of area: Area) -> [Int] {
        let rim = Int((Self.patchRim * scale).rounded(.up))
        var rows = [Int: ClosedRange<Int>]()
        var columns = [Int: ClosedRange<Int>]()
        for pixel in mark.pixels {
            let row = pixel / area.columns
            let column = pixel % area.columns
            rows[row] = rows[row].map { min($0.lowerBound, column)...max($0.upperBound, column) } ?? column...column
            columns[column] = columns[column].map { min($0.lowerBound, row)...max($0.upperBound, row) } ?? row...row
        }
        return rows.flatMap { row, reach in
            reach.filter { column in
                guard let depth = columns[column] else { return false }
                return column >= reach.lowerBound + rim && column <= reach.upperBound - rim && row >= depth.lowerBound + rim && row <= depth.upperBound - rim
            }.map { row * area.columns + $0 }
        }
    }

    private static func strongest(_ pixels: [Int], on background: Double, light: [Double]) -> Double {
        pixels.reduce(1) { max($0, ratio(light[$1], background)) }
    }

    func words(in frame: CGRect, ignoringEdges: Bool = false) -> DrawnWords? {
        guard let area = area(of: frame) else { return nil }
        let all = marks(in: area, ignoringEdges: ignoringEdges)
        let letterHeight = all.filter { !isSolid($0) }.map(\.height).max() ?? 0
        let found = all.filter { !(isSolid($0) && $0.width > Self.widestLetterShare * letterHeight && letterHeight > 0) }
        guard let tallest = found.map(\.height).max() else { return nil }
        var length = 0
        var lineEnd = -1
        var line: [Mark] = []
        func finishLine() {
            var reached = -1
            for mark in line.sorted(by: { $0.column < $1.column }) {
                length += max(0, mark.column + mark.width - 1 - max(reached, mark.column - 1))
                reached = max(reached, mark.column + mark.width - 1)
            }
            line = []
        }
        for mark in found.sorted(by: { $0.row < $1.row }) {
            if mark.row > lineEnd { finishLine() }
            line.append(mark)
            lineEnd = max(lineEnd, mark.row + mark.height - 1)
        }
        finishLine()
        return DrawnWords(tallest: CGFloat(tallest) / scale, length: CGFloat(length) / scale, ellipses: Self.ellipses(among: found, tallest: tallest))
    }

    private static func ellipses(among marks: [Mark], tallest: Int) -> Int {
        let dots = marks.filter { Double(max($0.width, $0.height)) <= dotShare * Double(tallest) && Double(max($0.width, $0.height)) <= 1.5 * Double(min($0.width, $0.height)) }
        func alike(_ first: Mark, _ second: Mark) -> Bool {
            let slack = max(1, dotLikeness * Double(first.width))
            return Double(abs(first.row - second.row)) <= slack && Double(abs(first.width - second.width)) <= slack
        }
        return dots.count { first in
            dots.contains { second in
                let gap = second.column - first.column
                guard gap > first.width, gap <= tallest, alike(first, second) else { return false }
                return dots.contains { third in alike(first, third) && Double(abs(third.column - second.column - gap)) <= max(1, 0.2 * Double(gap)) }
            }
        }
    }

    func tallestMark(in frame: CGRect) -> CGFloat? {
        area(of: frame).flatMap { marks(in: $0, ignoringEdges: true).map(\.height).max() }.map { CGFloat($0) / scale }
    }

    private struct Area {
        let columns: Int
        let rows: Int
        let light: [Double]
        let shades: [Int]
        let background: Double
    }

    private struct Mark {
        let pixels: [Int]
        let row: Int
        let column: Int
        let width: Int
        let height: Int
    }

    private func area(of frame: CGRect) -> Area? {
        let area = CGRect(x: frame.minX * scale, y: frame.minY * scale, width: frame.width * scale, height: frame.height * scale)
            .integral
            .intersection(CGRect(x: 0, y: 0, width: width, height: height))
        guard !area.isNull, area.width >= 2, area.height >= 2 else { return nil }
        let left = Int(area.minX)
        let top = Int(area.minY)
        let columns = Int(area.width)
        let rows = Int(area.height)
        let count = columns * rows
        var light = [Double](repeating: 0, count: count)
        var shades = [Int](repeating: 0, count: count)
        for row in 0..<rows {
            for column in 0..<columns {
                let at = ((top + row) * width + left + column) * 4
                let here = row * columns + column
                light[here] = 0.2126 * Self.channels[Int(bytes[at])] + 0.7152 * Self.channels[Int(bytes[at + 1])] + 0.0722 * Self.channels[Int(bytes[at + 2])]
                shades[here] = Int(bytes[at] >> 4) << 8 | Int(bytes[at + 1] >> 4) << 4 | Int(bytes[at + 2] >> 4)
            }
        }
        return Area(columns: columns, rows: rows, light: light, shades: shades, background: Self.commonest(Array(0..<count), light: light, shades: shades))
    }

    private func marks(in area: Area, ignoringEdges: Bool) -> [Mark] {
        let columns = area.columns
        let rows = area.rows
        var waiting = area.light.map { Self.ratio($0, area.background) >= Self.visibleContrast }
        for pixel in shadingFromTheEdges(of: area, onlyOutlines: !ignoringEdges) { waiting[pixel] = false }
        var found: [Mark] = []
        for start in waiting.indices where waiting[start] {
            waiting[start] = false
            var mark = [start]
            var next = 0
            var minColumn = columns, maxColumn = 0, minRow = rows, maxRow = 0
            while next < mark.count {
                let row = mark[next] / columns
                let column = mark[next] % columns
                next += 1
                minColumn = min(minColumn, column)
                maxColumn = max(maxColumn, column)
                minRow = min(minRow, row)
                maxRow = max(maxRow, row)
                for nearRow in max(0, row - 1)...min(rows - 1, row + 1) {
                    for nearColumn in max(0, column - 1)...min(columns - 1, column + 1) where waiting[nearRow * columns + nearColumn] {
                        waiting[nearRow * columns + nearColumn] = false
                        mark.append(nearRow * columns + nearColumn)
                    }
                }
            }
            guard mark.count >= Self.smallestMark else { continue }
            found.append(Mark(pixels: mark, row: minRow, column: minColumn, width: maxColumn - minColumn + 1, height: maxRow - minRow + 1))
        }
        return found
    }

    private func shadingFromTheEdges(of area: Area, onlyOutlines: Bool) -> [Int] {
        let columns = area.columns
        let rows = area.rows
        var shaded = area.light.map { Self.ratio($0, area.background) >= Self.shadingContrast }
        var dropped: [Int] = []
        func follow(from start: Int) {
            guard shaded[start] else { return }
            shaded[start] = false
            var reached = [start]
            var next = 0
            var minColumn = columns, maxColumn = 0, minRow = rows, maxRow = 0
            while next < reached.count {
                let row = reached[next] / columns
                let column = reached[next] % columns
                next += 1
                minColumn = min(minColumn, column)
                maxColumn = max(maxColumn, column)
                minRow = min(minRow, row)
                maxRow = max(maxRow, row)
                for nearRow in max(0, row - 1)...min(rows - 1, row + 1) {
                    for nearColumn in max(0, column - 1)...min(columns - 1, column + 1) where shaded[nearRow * columns + nearColumn] {
                        shaded[nearRow * columns + nearColumn] = false
                        reached.append(nearRow * columns + nearColumn)
                    }
                }
            }
            let sides = [minColumn == 0, maxColumn == columns - 1, minRow == 0, maxRow == rows - 1].count(where: { $0 })
            let box = (maxColumn - minColumn + 1) * (maxRow - minRow + 1)
            let isOutline = sides >= Self.outlineSides && Double(reached.count) <= Self.outlineFill * Double(box)
            if isOutline || !onlyOutlines { dropped += reached }
        }
        for column in 0..<columns {
            follow(from: column)
            follow(from: (rows - 1) * columns + column)
        }
        for row in 0..<rows {
            follow(from: row * columns)
            follow(from: row * columns + columns - 1)
        }
        return dropped
    }

    private func withoutDashes(_ marks: [Mark]) -> [Mark] {
        func isSmall(_ mark: Mark) -> Bool { CGFloat(max(mark.width, mark.height)) <= Self.dashSide * scale }
        let letters = marks.filter { !isSmall($0) }
        guard let left = letters.map(\.column).min(), let top = letters.map(\.row).min(),
              let right = letters.map({ $0.column + $0.width }).max(), let bottom = letters.map({ $0.row + $0.height }).max() else { return marks }
        func isOutside(_ mark: Mark) -> Bool {
            let column = mark.column + mark.width / 2
            let row = mark.row + mark.height / 2
            return column < left || column > right || row < top || row > bottom
        }
        guard marks.count(where: { isSmall($0) && isOutside($0) }) >= Self.fewestDashes else { return marks }
        return marks.filter { !(isSmall($0) && isOutside($0)) }
    }

    private static func commonest(_ indices: [Int], light: [Double], shades: [Int]) -> Double {
        var count = [Int](repeating: 0, count: 4096)
        var total = [Double](repeating: 0, count: 4096)
        for index in indices {
            count[shades[index]] += 1
            total[shades[index]] += light[index]
        }
        let top = count.indices.max { count[$0] < count[$1] } ?? 0
        return total[top] / Double(max(1, count[top]))
    }

    private static func ratio(_ first: Double, _ second: Double) -> Double {
        (max(first, second) + 0.05) / (min(first, second) + 0.05)
    }
}
