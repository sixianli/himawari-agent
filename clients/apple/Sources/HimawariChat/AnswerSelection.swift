import CoreText
import Foundation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

extension NSAttributedString.Key {
    static let lineRaise = NSAttributedString.Key("himawari.lineRaise")
}

struct AnswerSelection: @unchecked Sendable {
    enum Part: Hashable {
        case text(Int)
        case code(Int)
        case cell(Int, Int)
    }

    private struct Placed {
        let start: Int
        let map: [Int]
    }

    private struct Target {
        let part: Part
        let box: AnswerTextBox
        let frame: CGRect
    }

    let string: NSAttributedString
    private let placed: [Part: Placed]
    private let targets: [Target]

    static func make(_ layout: AnswerLayout) -> AnswerSelection {
        var builder = Builder()
        for (index, piece) in layout.pieces.enumerated() {
            switch piece {
            case let .text(box):
                builder.add(box, part: .text(index), frame: box.frame)
            case let .code(code):
                let frame = code.code.frame.offsetBy(dx: code.frame.minX, dy: code.frame.minY)
                builder.add(code.code, part: .code(index), frame: frame, ownParagraph: true)
            case let .table(table):
                for (cell, box) in table.cells.enumerated() {
                    builder.add(box, part: .cell(index, cell), frame: box.frame.offsetBy(dx: table.frame.minX, dy: table.frame.minY), table: table.frame.minY)
                }
            case .bar, .rule, .dot:
                continue
            }
        }
        return builder.finish()
    }

    func offset(of part: Part, at local: Int) -> Int? {
        guard let found = placed[part] else { return nil }
        return found.start + found.map[min(max(local, 0), found.map.count - 1)]
    }

    func offset(at point: CGPoint, scrolled: [Int: CGFloat] = [:]) -> Int? {
        func shown(_ target: Target) -> CGRect {
            switch target.part {
            case .text: target.frame
            case let .code(index), let .cell(index, _): target.frame.offsetBy(dx: -(scrolled[index] ?? 0), dy: 0)
            }
        }
        guard let target = targets.first(where: { shown($0).contains(point) })
            ?? targets.min(by: { Self.distance(point, shown($0)) < Self.distance(point, shown($1)) })
        else { return nil }
        let frame = shown(target)
        let box = target.box
        guard !box.lines.isEmpty else { return offset(of: target.part, at: 0) }
        let local = CGPoint(x: point.x - frame.minX, y: point.y - frame.minY)
        let row = min(max(Int(local.y / max(box.lineHeight, 1)), 0), box.lines.count - 1)
        let line = box.lines[row]
        let x = local.x - line.origin.x
        var index = CTLineGetStringIndexForPosition(line.line, CGPoint(x: x, y: 0))
        if index == kCFNotFound { index = line.range.location }
        if index > line.range.location, CTLineGetOffsetForStringIndex(line.line, index, nil) > x { index -= 1 }
        index = min(max(index, line.range.location), max(line.range.location, line.range.location + line.range.length - 1))
        return offset(of: target.part, at: index)
    }

    func rects(of range: NSRange) -> [(part: Part, rect: CGRect)] {
        targets.flatMap { target -> [(part: Part, rect: CGRect)] in
            guard let found = placed[target.part] else { return [] }
            let inside = found.map.indices.dropLast().filter { NSLocationInRange(found.start + found.map[$0], range) }
            guard let first = inside.first, let last = inside.last else { return [] }
            let words = NSRange(location: first, length: last - first + 1)
            return target.box.lines.enumerated().compactMap { row, line -> (part: Part, rect: CGRect)? in
                let shared = NSIntersectionRange(line.range, words)
                guard shared.length > 0 else { return nil }
                let left = CTLineGetOffsetForStringIndex(line.line, shared.location, nil)
                let right = NSMaxRange(shared) >= NSMaxRange(line.range) ? line.width : CTLineGetOffsetForStringIndex(line.line, NSMaxRange(shared), nil)
                return (target.part, CGRect(x: target.frame.minX + line.origin.x + left, y: target.frame.minY + CGFloat(row) * target.box.lineHeight, width: max(0, right - left), height: target.box.lineHeight))
            }
        }
    }

    private static func distance(_ point: CGPoint, _ rect: CGRect) -> CGFloat {
        let dx = max(rect.minX - point.x, 0, point.x - rect.maxX)
        let dy = max(rect.minY - point.y, 0, point.y - rect.maxY)
        return dx * dx + dy * dy
    }

    private struct Paragraph {
        var start: Int
        var spacing: CGFloat
        var lineHeight: CGFloat
        var first: CGFloat
        var rest: CGFloat
        var tabs: [CGFloat]
        var raise: CGFloat
    }

    private struct Builder {
        let result = NSMutableAttributedString()
        var placed: [Part: Placed] = [:]
        var targets: [Target] = []
        var paragraphs: [Paragraph] = []
        var previous: CGRect?
        var paragraphBottom: CGFloat = 0
        var table: CGFloat?

        mutating func add(_ box: AnswerTextBox, part: Part, frame: CGRect, ownParagraph: Bool = false, table: CGFloat? = nil) {
            let sameRow = !ownParagraph && previous.map { abs(frame.minY - $0.minY) < 0.5 && frame.minX >= $0.maxX - 0.5 && (table == nil || table == self.table) } ?? false
            if result.length > 0 {
                result.append(NSAttributedString(string: sameRow ? "\t" : "\n", attributes: Self.joinAttributes(from: box.string)))
            }
            let raise = Self.raise(box)
            if sameRow, var last = paragraphs.popLast() {
                last.rest = frame.minX
                last.tabs.append(frame.minX)
                last.lineHeight = max(last.lineHeight, box.lineHeight)
                paragraphs.append(last)
            } else {
                paragraphs.append(Paragraph(start: result.length, spacing: max(0, frame.minY - paragraphBottom), lineHeight: box.lineHeight, first: frame.minX, rest: frame.minX, tabs: [], raise: raise))
            }
            let (shown, map) = Self.stripped(box.string)
            placed[part] = Placed(start: result.length, map: map)
            targets.append(Target(part: part, box: box, frame: frame))
            result.append(shown)
            previous = frame
            self.table = table
            paragraphBottom = max(sameRow ? paragraphBottom : 0, frame.maxY)
        }

        func finish() -> AnswerSelection {
            for (index, paragraph) in paragraphs.enumerated() {
                let end = index + 1 < paragraphs.count ? paragraphs[index + 1].start : result.length
                guard end > paragraph.start else { continue }
                let style = NSMutableParagraphStyle()
                style.minimumLineHeight = paragraph.lineHeight
                style.maximumLineHeight = paragraph.lineHeight
                style.paragraphSpacingBefore = index == 0 ? 0 : paragraph.spacing
                style.firstLineHeadIndent = paragraph.first
                style.headIndent = paragraph.rest
                style.tabStops = paragraph.tabs.map { NSTextTab(textAlignment: .natural, location: $0) }
                style.lineBreakMode = .byWordWrapping
                let range = NSRange(location: paragraph.start, length: end - paragraph.start)
                result.addAttribute(.paragraphStyle, value: style, range: range)
                result.addAttribute(.lineRaise, value: paragraph.raise, range: range)
            }
            return AnswerSelection(string: result, placed: placed, targets: targets)
        }

        static func raise(_ box: AnswerTextBox) -> CGFloat {
            guard let first = box.lines.first else { return 0 }
            var ascent: CGFloat = 0
            var descent: CGFloat = 0
            CTLineGetTypographicBounds(first.line, &ascent, &descent, nil)
            return max(0, (box.lineHeight - ascent - descent) / 2)
        }

        static func joinAttributes(from string: NSAttributedString) -> [NSAttributedString.Key: Any] {
            guard string.length > 0 else { return [:] }
            return string.attributes(at: 0, effectiveRange: nil)
        }

        static func stripped(_ string: NSAttributedString) -> (NSAttributedString, [Int]) {
            let pads = AnswerPad.ranges(in: string)
            guard !pads.isEmpty else { return (string, Array(0...string.length)) }
            let shown = NSMutableAttributedString(attributedString: string)
            for pad in pads.reversed() {
                let width = (pad.location..<NSMaxRange(pad)).reduce(0) { $0 + (AnswerPad.shownWidth(string, at: $1) ?? 0) }
                if pad.location > 0 { shown.addKern(width, at: NSRange(location: pad.location - 1, length: 1)) }
                shown.deleteCharacters(in: pad)
            }
            var map: [Int] = []
            var kept = 0
            for index in 0..<string.length {
                map.append(kept)
                if AnswerPad.whole(string, at: index) == nil { kept += 1 }
            }
            map.append(kept)
            return (shown, map)
        }
    }
}
