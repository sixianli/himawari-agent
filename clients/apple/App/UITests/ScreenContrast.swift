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
    static let patchFill = 0.8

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
        return marks(in: area, ignoringEdges: ignoringEdges).map { mark in
            let isPatch = CGFloat(min(mark.width, mark.height)) >= Self.patchSide * scale
                && Double(mark.pixels.count) >= Self.patchFill * Double(mark.width * mark.height)
            let behind = isPatch ? Self.commonest(mark.pixels, light: area.light, shades: area.shades) : area.background
            return mark.pixels.reduce(1) { max($0, Self.ratio(area.light[$1], behind)) }
        }.min()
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
            let onEdge = minColumn == 0 || minRow == 0 || maxColumn == columns - 1 || maxRow == rows - 1
            if ignoringEdges && onEdge { continue }
            found.append(Mark(pixels: mark, width: maxColumn - minColumn + 1, height: maxRow - minRow + 1))
        }
        return found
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
