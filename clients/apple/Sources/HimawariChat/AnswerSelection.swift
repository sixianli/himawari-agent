import CoreGraphics
import CoreText
import Foundation

struct WordRow: Sendable {
    let start: Int
    let lefts: [CGFloat]
    let rights: [CGFloat]
    let top: CGFloat
    let bottom: CGFloat
    var scroller: Int?
    var reach: ClosedRange<CGFloat>?

    var range: NSRange {
        NSRange(location: start, length: lefts.count)
    }

    fileprivate func shift(_ scrolled: [Int: CGFloat]) -> CGFloat {
        scroller.flatMap { scrolled[$0] } ?? 0
    }

    fileprivate func span(_ scrolled: [Int: CGFloat]) -> ClosedRange<CGFloat> {
        let shift = shift(scrolled)
        let left = (lefts.first ?? 0) - shift
        return left...max(left, (rights.last ?? 0) - shift)
    }
}

struct WordRows: Sendable {
    static let none = WordRows(length: 0, rows: [])
    let length: Int
    let rows: [WordRow]

    func character(at point: CGPoint, scrolled: [Int: CGFloat] = [:]) -> Int? {
        guard let row = nearest(to: point, scrolled) else { return nil }
        guard !row.lefts.isEmpty else { return row.start }
        let x = point.x + row.shift(scrolled)
        let found = row.rights.firstIndex { x < $0 } ?? row.lefts.count - 1
        return row.start + found
    }

    func boundary(at point: CGPoint, scrolled: [Int: CGFloat] = [:]) -> Int? {
        guard let row = nearest(to: point, scrolled) else { return nil }
        let x = point.x + row.shift(scrolled)
        let found = zip(row.lefts, row.rights).enumerated().first { x < ($0.element.0 + $0.element.1) / 2 }?.offset
        return row.start + (found ?? row.lefts.count)
    }

    func rects(of range: NSRange, scrolled: [Int: CGFloat] = [:]) -> [CGRect] {
        rows.compactMap { row in
            let shared = NSIntersectionRange(row.range, range)
            guard shared.length > 0 else { return nil }
            let shift = row.shift(scrolled)
            var left = row.lefts[shared.location - row.start] - shift
            var right = row.rights[NSMaxRange(shared) - 1 - row.start] - shift
            if let reach = row.reach {
                left = min(max(left, reach.lowerBound), reach.upperBound)
                right = min(max(right, reach.lowerBound), reach.upperBound)
            }
            guard right > left else { return nil }
            return CGRect(x: left, y: row.top, width: right - left, height: row.bottom - row.top)
        }
    }

    func caret(at offset: Int, scrolled: [Int: CGFloat] = [:]) -> CGRect? {
        func standing(_ x: CGFloat, in row: WordRow) -> CGRect {
            CGRect(x: x - row.shift(scrolled), y: row.top, width: .zero, height: row.bottom - row.top)
        }
        if let row = rows.first(where: { NSLocationInRange(offset, $0.range) }) {
            return standing(row.lefts[offset - row.start], in: row)
        }
        guard let row = rows.last(where: { NSMaxRange($0.range) <= offset }) ?? rows.first else { return nil }
        return standing(row.rights.last ?? 0, in: row)
    }

    private func nearest(to point: CGPoint, _ scrolled: [Int: CGFloat]) -> WordRow? {
        func away(_ row: WordRow) -> (CGFloat, CGFloat) {
            let span = row.span(scrolled)
            return (max(row.top - point.y, 0, point.y - row.bottom), max(span.lowerBound - point.x, 0, point.x - span.upperBound))
        }
        return rows.min { away($0) < away($1) }
    }
}

struct AnswerSelection: Sendable {
    let string: String
    let words: WordRows

    static func make(_ layout: AnswerLayout) -> AnswerSelection {
        var builder = Builder(width: layout.style.width)
        for (index, piece) in layout.pieces.enumerated() {
            switch piece {
            case let .text(box):
                builder.add(box, frame: box.frame)
            case let .code(code):
                builder.add(code.code, frame: code.code.frame.offsetBy(dx: code.frame.minX, dy: code.frame.minY), ownParagraph: true, scroller: index)
            case let .table(table):
                for box in table.cells {
                    builder.add(box, frame: box.frame.offsetBy(dx: table.frame.minX, dy: table.frame.minY), table: table.frame.minY, scroller: index)
                }
            case .bar, .rule, .dot, .drawing:
                continue
            }
        }
        return AnswerSelection(string: builder.text as String, words: WordRows(length: builder.text.length, rows: builder.rows))
    }

    private struct Builder {
        let width: CGFloat
        let text = NSMutableString()
        var rows: [WordRow] = []
        var previous: CGRect?
        var table: CGFloat?

        init(width: CGFloat) {
            self.width = width
        }

        mutating func add(_ box: AnswerTextBox, frame: CGRect, ownParagraph: Bool = false, table: CGFloat? = nil, scroller: Int? = nil) {
            let sameRow = !ownParagraph && previous.map { abs(frame.minY - $0.minY) < 0.5 && frame.minX >= $0.maxX - 0.5 && (table == nil || table == self.table) } ?? false
            if text.length > 0 { text.append(sameRow ? "\t" : "\n") }
            let start = text.length
            var kept = 0
            for (index, line) in box.lines.enumerated() {
                let shown = (line.range.location..<NSMaxRange(line.range)).filter { AnswerPad.whole(box.string, at: $0) == nil }
                let x = frame.minX + line.origin.x
                rows.append(WordRow(
                    start: start + kept,
                    lefts: shown.map { x + CTLineGetOffsetForStringIndex(line.line, $0, nil) },
                    rights: shown.map { x + CTLineGetOffsetForStringIndex(line.line, $0 + 1, nil) },
                    top: frame.minY + CGFloat(index) * box.lineHeight,
                    bottom: frame.minY + CGFloat(index + 1) * box.lineHeight,
                    scroller: scroller,
                    reach: scroller == nil ? nil : 0...width
                ))
                kept += shown.count
            }
            text.append(AnswerPad.removed(from: box.string))
            previous = frame
            self.table = table
        }
    }
}
