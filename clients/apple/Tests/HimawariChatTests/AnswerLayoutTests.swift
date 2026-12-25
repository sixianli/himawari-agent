import CoreText
import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

struct AnswerLayoutTests {
    private let style = AnswerStyle(width: 320, displayScale: 3)

    private func boxes(_ layout: AnswerLayout) -> [AnswerTextBox] {
        layout.pieces.compactMap { piece in
            if case let .text(box) = piece { return box }
            return nil
        }
    }

    private func frames(_ layout: AnswerLayout) -> [CGRect] {
        layout.pieces.map { piece in
            switch piece {
            case let .text(box): box.frame
            case let .bar(rect), let .rule(rect), let .dot(rect): rect
            case let .code(box): box.frame
            case let .table(box): box.frame
            }
        }
    }

    @Test func aLongAnswerWithCodeAndATableIsOneLayoutInReadingOrder() {
        let paragraph = String(repeating: "大阪站附近的午餐选择很多，", count: 30)
        let text = "\(paragraph)\n\n```swift\nlet a = 1\n```\n\n\(paragraph)\n\n| 出发 | 到站 |\n| --- | --- |\n| 9:30 | 12:03 |\n\n好的"
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: style)
        let kinds = layout.pieces.map { piece -> String in
            switch piece {
            case .text: "text"
            case .code: "code"
            case .table: "table"
            default: "other"
            }
        }
        #expect(kinds == ["text", "code", "text", "table", "text"])
        let tops = frames(layout).map(\.minY)
        #expect(tops == tops.sorted())
        for (upper, lower) in zip(frames(layout), frames(layout).dropFirst()) {
            #expect(upper.maxY <= lower.minY + 0.001)
        }
        #expect(layout.size.height >= (frames(layout).map(\.maxY).max() ?? 0))
        #expect(layout.size.width == style.width)
        #expect(boxes(layout).first.map { $0.lines.count > 3 } == true)
    }

    @Test func aShortPlainAnswerHugsItsTextWhileAListFillsTheBubble() {
        let short = AnswerLayoutEngine.make("好的", streaming: false, style: style)
        #expect(short.size.width > 0)
        #expect(short.size.width < style.width / 2)
        let list = AnswerLayoutEngine.make("- 好的", streaming: false, style: style)
        #expect(list.size.width == style.width)
    }

    @Test func linksGetATappableAreaAndAnUnderlineAndInlineCodeGetsABackground() throws {
        let layout = AnswerLayoutEngine.make("看 [这里](https://example.com) 和 `npm test`", streaming: false, style: style)
        let box = try #require(boxes(layout).first)
        let link = try #require(box.links.first)
        #expect(link.url.absoluteString == "https://example.com")
        #expect(link.text == "这里")
        #expect(!link.rects.isEmpty)
        #expect(link.underlines.count == link.rects.count)
        #expect(box.marks.count == 1)
        #expect(box.spoken == "看 这里 和 npm test")
    }

    @Test func aBareAddressIsReadAsItsSiteAndPathWordsWhileANamedLinkKeepsItsName() throws {
        let layout = AnswerLayoutEngine.make("[JR 东海官网](https://jr-central.co.jp) 也可以看 https://www.jr-central.co.jp/timetable 。", streaming: false, style: style)
        let links = try #require(boxes(layout).first).links
        #expect(links.map(\.url.absoluteString) == ["https://jr-central.co.jp", "https://www.jr-central.co.jp/timetable"])
        #expect(links.map(\.spoken) == ["JR 东海官网", "jr-central.co.jp timetable"])
    }

    @Test func aLongCodeLineScrollsSidewaysInsteadOfWrapping() throws {
        let line = String(repeating: "abcdefghij", count: 20)
        let layout = AnswerLayoutEngine.make("```\n\(line)\n```", streaming: false, style: style)
        guard case let .code(box) = try #require(layout.pieces.first) else {
            Issue.record("expected a code block")
            return
        }
        #expect(box.code.lines.count == 1)
        #expect(box.contentWidth > style.width)
        #expect(box.frame.width == style.width)
    }

    @Test func jsonWrittenOnOneLineIsLaidOutAndCanBeOpened() throws {
        let layout = AnswerLayoutEngine.make("```\n{\"name\":\"Peashooter\",\"cost\":[100,125]}\n```", streaming: false, style: style)
        guard case let .code(box) = try #require(layout.pieces.first) else {
            Issue.record("expected a code block")
            return
        }
        #expect(box.isJSON)
        #expect(box.language?.spoken == "json")
        #expect(box.source.contains("\n"))
        #expect(box.code.lines.count > 3)
    }

    @Test func otherCodeKeepsItsOwnLinesAndHasNothingToOpen() throws {
        let layout = AnswerLayoutEngine.make("```swift\nlet cost = [100, 125]\n```", streaming: false, style: style)
        guard case let .code(box) = try #require(layout.pieces.first) else {
            Issue.record("expected a code block")
            return
        }
        #expect(!box.isJSON)
        #expect(box.source == "let cost = [100, 125]")
        #expect(box.code.lines.count == 1)
    }

    @Test func theStreamingDotFollowsTheLastSentenceOrSitsOnItsOwnLineAfterAList() throws {
        let sentence = AnswerLayoutEngine.make("正在写", streaming: true, style: style)
        let last = try #require(boxes(sentence).last)
        let dot = try #require(last.dot)
        #expect(dot.minX > 0)
        #expect(sentence.pieces.count == 1)
        let list = AnswerLayoutEngine.make("- 一\n- 二", streaming: true, style: style)
        guard case let .dot(alone) = try #require(list.pieces.last) else {
            Issue.record("expected the dot on its own line")
            return
        }
        #expect(alone.minX == 0)
        let finished = AnswerLayoutEngine.make("正在写", streaming: false, style: style)
        #expect(boxes(finished).last?.dot == nil)
    }

    @Test func aPreparedAnswerIsReusedWithoutBeingLaidOutAgainWhileShowing() {
        let layouts = AnswerLayouts(limit: 10)
        let text = "预先排好的回答"
        layouts.prepare([text], style: style)
        let first = layouts.layout(text, streaming: false, style: style)
        let second = layouts.layout(text, streaming: false, style: style)
        #expect(first === second)
        #expect(layouts.builtWhileShowing == 0)
        _ = layouts.layout(text, streaming: false, style: AnswerStyle(width: 200, displayScale: 3))
        #expect(layouts.builtWhileShowing == 1)
    }

    @Test func darkModeGetsItsOwnLayoutWithLightText() {
        let light = AnswerLayoutEngine.make("你好", streaming: false, style: style)
        var darkStyle = style
        darkStyle.dark = true
        let dark = AnswerLayoutEngine.make("你好", streaming: false, style: darkStyle)
        #expect(light.palette.text != dark.palette.text)
        #expect(AnswerLayouts.key("你好", streaming: false, style: style) != AnswerLayouts.key("你好", streaming: false, style: darkStyle))
    }
}
