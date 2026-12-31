import CoreText
import Foundation
import Testing
@testable import HimawariChat

struct AnswerSelectionTests {
    private let style = AnswerStyle(width: 320, displayScale: 3)

    private func center(of word: String, in layout: AnswerLayout) -> CGPoint? {
        for piece in layout.pieces {
            guard case let .text(box) = piece else { continue }
            let range = (box.string.string as NSString).range(of: word)
            guard range.location != NSNotFound else { continue }
            for line in box.lines where NSIntersectionRange(line.range, range).length == range.length {
                let start = CTLineGetOffsetForStringIndex(line.line, range.location, nil)
                let end = CTLineGetOffsetForStringIndex(line.line, range.location + range.length, nil)
                let row = CGFloat(box.lines.firstIndex { $0 === line } ?? 0)
                return CGPoint(x: box.frame.minX + line.origin.x + (start + end) / 2, y: box.frame.minY + (row + 0.5) * box.lineHeight)
            }
        }
        return nil
    }

    @Test func aWordPressedDeepInALongParagraphPointsAtThatWordInTheSelectableText() {
        let filler = String(repeating: "大阪站附近的午餐选择很多，", count: 12)
        let text = "\(filler)最后记得带上报价单。\(filler)"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        let point = center(of: "报价单", in: layout)
        #expect(point != nil)
        let offset = point.flatMap { selection.words.character(at: $0) }
        let target = (selection.string as NSString).range(of: "报价单")
        #expect(offset.map { NSLocationInRange($0, target) } == true)
    }

    @Test func pressingAnyCharacterOfAChineseOrEnglishWordPicksTheWholeWord() {
        let words = ["菠萝", "桃子", "香蕉", "出门", "receipt"]
        let text = "这周的水果：\n\n" + words.map { "- \($0)" }.joined(separator: "\n")
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let string = AnswerSelection.make(layout).string as NSString
        for word in words {
            let range = string.range(of: word)
            #expect(range.location != NSNotFound)
            for offset in range.location..<NSMaxRange(range) {
                let span = WordSpan.around(offset, in: string)
                #expect(span.map { string.substring(with: $0) } == word, "pressing character \(offset - range.location) of \(word)")
            }
        }
    }

    @Test func aListItemBelowAHeadingAndAParagraphPointsAtItsOwnWord() {
        let items = (1...12).map { "- 第\($0)步：把时间核对一遍" }.joined(separator: "\n")
        let text = "## 安排\n\n先说结论，下面一条条列出来。\n\n\(items)"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        guard let point = center(of: "第9步", in: layout), let offset = selection.words.character(at: point) else {
            Issue.record("no point for 第9步")
            return
        }
        let target = (selection.string as NSString).range(of: "第9步")
        #expect(NSLocationInRange(offset, target))
        let lines = selection.string.components(separatedBy: "\n")
        #expect(lines.contains("•\t第9步：把时间核对一遍"))
    }

    @Test func inlineCodeSpacingDoesNotShowUpInTheSelectableText() {
        let text = "车上可以把 `报价单 v3` 再过一遍"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        #expect(!selection.string.contains("\u{2009}"))
        #expect(selection.string == "车上可以把 报价单 v3 再过一遍")
        guard let point = center(of: "再过", in: layout), let offset = selection.words.character(at: point) else {
            Issue.record("no point for 再过")
            return
        }
        #expect(NSLocationInRange(offset, (selection.string as NSString).range(of: "再过")))
    }

    @Test func eachTableCellAndTheCodeArePartOfTheSelectableTextInReadingOrder() {
        let text = "看表：\n\n| 出发 | 到站 |\n| --- | --- |\n| 9:30 | 12:03 |\n\n```\nlet a = 1\n```"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        #expect(selection.string.hasPrefix("看表：\n出发\t到站\n9:30\t12:03\n"))
        #expect(selection.string.contains("let a = 1"))
    }

    private func drawn(_ layout: AnswerLayout) -> [(character: String, left: CGFloat, top: CGFloat)] {
        layout.pieces.flatMap { piece -> [(character: String, left: CGFloat, top: CGFloat)] in
            guard case let .text(box) = piece else { return [] }
            let whole = box.string.string as NSString
            return box.lines.enumerated().flatMap { row, line in
                (line.range.location..<NSMaxRange(line.range)).filter { AnswerPad.whole(box.string, at: $0) == nil }.map {
                    (whole.substring(with: NSRange(location: $0, length: 1)), box.frame.minX + line.origin.x + CTLineGetOffsetForStringIndex(line.line, $0, nil), box.frame.minY + CGFloat(row) * box.lineHeight)
                }
            }
        }
    }

    private static let bread = "## 今天的面包\n\n面包店在青葉ベーカリー南口店隔壁，傍晚六点打烊；下周三换新模具，换好以前只卖吐司。\n\n- 别忘了 `oven --preheat`，黑麦粉 5kg，**放阴凉处**\n- 第二条：先称面粉、再加水"

    private static let widths: [CGFloat] = [260, 311, 333] + stride(from: 322, through: 344, by: 2)

    @Test(arguments: [bread, DemoChatFixtures.mixedQuotesAnswer], widths)
    func everyCharacterIsSelectedExactlyWhereItIsDrawn(text: String, width: CGFloat) {
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: width, displayScale: 3))
        let selection = AnswerSelection.make(layout)
        let whole = selection.string as NSString
        let selected = selection.words.rows.flatMap { row in
            row.lefts.indices.map { (whole.substring(with: NSRange(location: row.start + $0, length: 1)), row.lefts[$0], row.top) }
        }
        let seen = drawn(layout)
        #expect(selected.count == seen.count && seen.count > 80)
        for (one, other) in zip(selected, seen) {
            #expect(one.0 == other.character && abs(one.1 - other.left) < 0.01 && abs(one.2 - other.top) < 0.01, "\(other) is selected at \(one)")
        }
        #expect(selection.words.rows.count == layout.pieces.reduce(0) { if case let .text(box) = $1 { $0 + box.lines.count } else { $0 } })
    }

    @Test func aBoundaryIsTheOneNearestTheFingerAndTheCaretStandsThere() {
        let layout = AnswerLayoutEngine.make("大阪站附近的午餐", streaming: false, style: style)
        let words = AnswerSelection.make(layout).words
        let row = words.rows[0]
        let y = (row.top + row.bottom) / 2
        #expect(words.boundary(at: CGPoint(x: row.lefts[2] + 1, y: y)) == 2)
        #expect(words.boundary(at: CGPoint(x: row.rights[2] - 1, y: y)) == 3)
        #expect(words.boundary(at: CGPoint(x: 900, y: y)) == 8)
        #expect(words.caret(at: 3)?.minX == row.lefts[3])
        #expect(words.caret(at: 8)?.minX == row.rights[7])
    }
}
