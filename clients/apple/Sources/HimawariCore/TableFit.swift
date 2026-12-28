import Foundation

public struct TableWord: Equatable, Sendable {
    public let width: CGFloat
    public let space: Bool

    public init(width: CGFloat, space: Bool) {
        self.width = width
        self.space = space
    }
}

public enum TableShape: Equatable, Sendable {
    case columns([CGFloat])
    case records(labelWidth: CGFloat?)
}

public enum TableFit {
    private static let rounding: CGFloat = 0.01

    public static func unbroken(_ segments: [String]) -> [String] {
        var words: [String] = []
        for segment in segments {
            if let last = words.last, !isSpace(last), !isSpace(segment), sticks(segment, to: last) {
                words[words.count - 1] = last + segment
            } else {
                words.append(segment)
            }
        }
        return words
    }

    public static func isSpace(_ text: String) -> Bool {
        text.allSatisfy(\.isWhitespace)
    }

    private static func sticks(_ segment: String, to word: String) -> Bool {
        guard let first = segment.unicodeScalars.first, let last = word.unicodeScalars.last else { return true }
        if first.isASCII, last.isASCII { return true }
        switch first.properties.generalCategory {
        case .closePunctuation, .finalPunctuation, .otherPunctuation: return true
        default: break
        }
        switch last.properties.generalCategory {
        case .openPunctuation, .initialPunctuation: return true
        default: return false
        }
    }

    public static func lines(_ words: [TableWord], within width: CGFloat) -> [Range<Int>] {
        var ranges: [Range<Int>] = []
        breakLines(words, within: width) { ranges.append($0) }
        return ranges
    }

    private static func lineCount(_ words: [TableWord], within width: CGFloat) -> Int {
        var count = 0
        breakLines(words, within: width) { _ in count += 1 }
        return count
    }

    private static func breakLines(_ words: [TableWord], within width: CGFloat, line: (Range<Int>) -> Void) {
        guard !words.isEmpty else { return }
        var start = 0
        var used: CGFloat = 0
        for (index, word) in words.enumerated() {
            if !word.space, used > 0, used + word.width > width + rounding {
                line(start..<index)
                start = index
                used = 0
            }
            used += word.width
        }
        line(start..<words.count)
    }

    public static func shape(cells: [[[TableWord]]], width: CGFloat, lineHeight: CGFloat, gap: CGFloat, labelGap: CGFloat) -> TableShape {
        let columns = cells.map(\.count).max() ?? 0
        guard columns > 1 else { return .columns(columns == 0 ? [] : [width]) }
        let byColumn = (0..<columns).map { column in cells.map { column < $0.count ? $0[column] : [] } }
        let natural = byColumn.map { widest($0, wholeWidth) }
        let least = byColumn.map { widest($0, widestWord) }
        let room = width - gap * CGFloat(columns - 1)
        if natural.reduce(0, +) <= room { return .columns(natural) }
        if least.reduce(0, +) <= room, let widths = balanced(byColumn, natural: natural, least: least, room: room, lineHeight: lineHeight) {
            return .columns(widths)
        }
        let label = widest((cells.first ?? []).dropFirst(), wholeWidth)
        let values = cells.dropFirst().flatMap { $0.dropFirst() }
        let beside = width - label - labelGap
        let fits = widest(values, widestWord) <= beside && !values.contains { isStrip(lineCount($0, within: beside), width: beside, lineHeight: lineHeight) }
        return .records(labelWidth: fits ? label : nil)
    }

    private static func isStrip(_ lines: Int, width: CGFloat, lineHeight: CGFloat) -> Bool {
        lines > 1 && CGFloat(lines) * lineHeight > width
    }

    private static func widest(_ cells: some Sequence<[TableWord]>, _ measure: ([TableWord]) -> CGFloat) -> CGFloat {
        cells.reduce(0) { max($0, measure($1)) }.rounded(.up)
    }

    private static func wholeWidth(_ words: [TableWord]) -> CGFloat {
        words.reduce(0) { $0 + $1.width }
    }

    private static func widestWord(_ words: [TableWord]) -> CGFloat {
        words.reduce(0) { $1.space ? $0 : max($0, $1.width) }
    }

    private struct Cost {
        var strips = 0
        var height = 0
        var lines = 0

        var rank: (Int, Int, Int) {
            (strips, height, lines)
        }
    }

    private static func balanced(_ byColumn: [[[TableWord]]], natural: [CGFloat], least: [CGFloat], room: CGFloat, lineHeight: CGFloat) -> [CGFloat]? {
        let spare = room - least.reduce(0, +)
        let wanted = zip(natural, least).map { $0 - $1 }
        let total = max(wanted.reduce(0, +), 1)
        var widths = zip(least, wanted).map { $0 + (spare * $1 / total).rounded(.down) }
        func counts(_ column: Int, _ width: CGFloat) -> [Int] {
            byColumn[column].map { lineCount($0, within: width) }
        }
        func cost(_ lines: [[Int]], _ widths: [CGFloat]) -> Cost {
            var cost = Cost()
            for row in lines[0].indices {
                var tallest = 0
                for column in lines.indices {
                    let count = lines[column][row]
                    tallest = max(tallest, count)
                    cost.lines += count
                    if isStrip(count, width: widths[column], lineHeight: lineHeight) { cost.strips += 1 }
                }
                cost.height += tallest
            }
            return cost
        }
        var lines = widths.indices.map { counts($0, widths[$0]) }
        var best = cost(lines, widths)
        var step = lineHeight * 4
        while step >= lineHeight / 4 {
            var moved = false
            for from in widths.indices {
                for to in widths.indices where from != to && widths[from] - step >= least[from] {
                    var nextWidths = widths
                    nextWidths[from] -= step
                    nextWidths[to] += step
                    var nextLines = lines
                    nextLines[from] = counts(from, nextWidths[from])
                    nextLines[to] = counts(to, nextWidths[to])
                    let next = cost(nextLines, nextWidths)
                    guard next.rank < best.rank else { continue }
                    (widths, lines, best, moved) = (nextWidths, nextLines, next, true)
                }
            }
            if !moved { step /= 2 }
        }
        return best.strips == 0 ? widths : nil
    }
}
