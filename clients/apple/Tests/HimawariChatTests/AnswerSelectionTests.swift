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
        let offset = point.flatMap { selection.offset(at: $0) }
        let target = (selection.string.string as NSString).range(of: "报价单")
        #expect(offset.map { NSLocationInRange($0, target) } == true)
    }

    @Test func pressingAnyCharacterOfAChineseOrEnglishWordPicksTheWholeWord() {
        let words = ["菠萝", "桃子", "香蕉", "出门", "receipt"]
        let text = "这周的水果：\n\n" + words.map { "- \($0)" }.joined(separator: "\n")
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let string = AnswerSelection.make(layout).string.string as NSString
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
        guard let point = center(of: "第9步", in: layout), let offset = selection.offset(at: point) else {
            Issue.record("no point for 第9步")
            return
        }
        let target = (selection.string.string as NSString).range(of: "第9步")
        #expect(NSLocationInRange(offset, target))
        let lines = selection.string.string.components(separatedBy: "\n")
        #expect(lines.contains("•\t第9步：把时间核对一遍"))
    }

    @Test func inlineCodeSpacingDoesNotShowUpInTheSelectableText() {
        let text = "车上可以把 `报价单 v3` 再过一遍"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        #expect(!selection.string.string.contains("\u{2009}"))
        #expect(selection.string.string == "车上可以把 报价单 v3 再过一遍")
        guard let point = center(of: "再过", in: layout), let offset = selection.offset(at: point) else {
            Issue.record("no point for 再过")
            return
        }
        #expect(NSLocationInRange(offset, (selection.string.string as NSString).range(of: "再过")))
    }

    @Test func eachTableCellAndTheCodeArePartOfTheSelectableTextInReadingOrder() {
        let text = "看表：\n\n| 出发 | 到站 |\n| --- | --- |\n| 9:30 | 12:03 |\n\n```\nlet a = 1\n```"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let selection = AnswerSelection.make(layout)
        #expect(selection.string.string.hasPrefix("看表：\n出发\t到站\n9:30\t12:03\n"))
        #expect(selection.string.string.contains("let a = 1"))
    }
}
