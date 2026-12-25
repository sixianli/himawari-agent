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

    private func table(_ rows: [String], width: CGFloat, smallScale: CGFloat = 1) throws -> AnswerTableBox {
        let divider = "|" + String(repeating: " --- |", count: rows[0].split(separator: "|").count)
        let text = ([rows[0], divider] + rows.dropFirst()).joined(separator: "\n")
        let layout = AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: width, smallScale: smallScale, displayScale: 3))
        return try #require(layout.pieces.compactMap { piece in
            if case let .table(box) = piece { return box }
            return nil
        }.first)
    }

    private let phrases = [
        "| 部分 | 意思 |",
        "| **ぶっちゃけ** | 口语，等于“坦白说”“说真的”。 |",
        "| **日本人の自分も** | “身为日本人的我自己也”。 |",
        "| **Xやるまで** | “直到玩 X 之前”。 |",
        "| **こんなヤバい連中の国** | “这种危险/离谱家伙的国家”。 |",
        "| **だと思ってなかった** | “（之前）没想过是……”。 |",
    ]

    private let laptops = [
        "| 型号 | 屏幕 | 内存 | 重量 | 续航 | 适合谁 |",
        "| 轻薄款 A | 13.6 英寸，亮度够在窗边用 | 16 GB，买后不能加 | 1.24 kg | 看视频约 15 小时 | 每天背着走，主要写代码、开会的人 |",
        "| 性能款 B | 14.2 英寸，刷新率高，滚动更顺 | 24 GB，可选到 48 GB | 1.55 kg |  | 要跑本地模型或剪视频的人 |",
    ]

    @Test(arguments: [288, 333, 700] as [CGFloat], [1, 1.4, 3.2] as [CGFloat])
    func everyWordOfATableIsInsideTheBubbleAtEveryWidthAndTextSize(width: CGFloat, smallScale: CGFloat) throws {
        for rows in [phrases, laptops] {
            let box = try table(rows, width: width, smallScale: smallScale)
            #expect(box.frame.width == width)
            #expect(box.cells.map(\.frame.maxX).max() ?? 0 <= width + 0.5)
            #expect(box.cells.map(\.frame.maxY).max() ?? 0 <= box.frame.height + 0.5)
            for (index, cell) in box.cells.enumerated() where cell.frame.width > 0 {
                #expect(!box.cells.dropFirst(index + 1).contains { $0.frame.width > 0 && $0.frame.insetBy(dx: 0.5, dy: 0.5).intersects(cell.frame) })
            }
        }
    }

    @Test func aTwoColumnTableOnAPhoneKeepsItsColumnsAndReadsRowByRow() throws {
        let box = try table(phrases, width: 333)
        #expect(box.rows.count == 6)
        #expect(box.rows.map(\.header) == [true, false, false, false, false, false])
        #expect(box.rows[1].spoken == "ぶっちゃけ, 口语，等于“坦白说”“说真的”。")
        #expect(Set(box.cells.map(\.frame.minX)).count == 2)
    }

    @Test func aTableTooTightForAPhoneReadsAsOneRecordPerRowAndLeavesOutEmptyCells() throws {
        let box = try table(laptops, width: 333)
        #expect(box.rows.map(\.spoken) == [
            "轻薄款 A, 屏幕 13.6 英寸，亮度够在窗边用, 内存 16 GB，买后不能加, 重量 1.24 kg, 续航 看视频约 15 小时, 适合谁 每天背着走，主要写代码、开会的人",
            "性能款 B, 屏幕 14.2 英寸，刷新率高，滚动更顺, 内存 24 GB，可选到 48 GB, 重量 1.55 kg, 适合谁 要跑本地模型或剪视频的人",
        ])
        #expect(box.separators.count == 1)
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
