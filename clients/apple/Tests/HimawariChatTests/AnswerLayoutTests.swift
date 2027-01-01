import CoreText
import Foundation
import HimawariCore
import HimawariDesign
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
            case let .drawing(box): box.frame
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

    private func drawings(_ text: String, slots: [String: DrawingSlots.Slot]) -> AnswerLayout {
        AnswerLayoutEngine.make(text, streaming: false, style: style, drawings: DrawingSlots(slots: slots))
    }

    @Test func aPictureTakesItsOwnHeightBetweenTheWordsAroundIt() throws {
        let moon = MessageFile(fileId: "m", name: "moon.html", kind: .web, mediaType: "text/html", sizeBytes: 1)
        let layout = drawings("先看\n\n![月相](moon.html)\n\n再拖", slots: ["moon.html": .init(file: moon, height: 210)])
        try #require(layout.pieces.count == 3)
        guard case let .drawing(box) = layout.pieces[1] else { Issue.record("no picture"); return }
        #expect(box.file == moon)
        #expect(box.frame.size == CGSize(width: style.width, height: 210))
        #expect(frames(layout)[0].maxY <= box.frame.minY)
        #expect(box.frame.maxY <= frames(layout)[2].minY)
    }

    @Test func aPictureThatCannotBeDrawnLeavesItsWordsAndNoHole() {
        let missing = drawings("先看\n\n![月相](moon.html)", slots: [:])
        #expect(missing.pieces.count == AnswerLayoutEngine.make("先看\n\n月相", streaming: false, style: style).pieces.count)
        #expect(!missing.pieces.contains { if case .drawing = $0 { true } else { false } })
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
        #expect(link.touchAreas == link.rects.map { $0.insetBy(dx: -4, dy: -4) })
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

    private let size = DesignTokens.TypeScale.answer.size

    private func rightEdge(_ line: AnswerLine) -> CGFloat {
        line.origin.x + line.width
    }

    @Test(arguments: [288, 320, 333] as [CGFloat])
    func everyLineStartsAtTheLeftAndNoBlankIsAddedBetweenCharacters(width: CGFloat) throws {
        let text = "因为微信里「打开文件」那一步不会运行网页脚本，所以想让它能玩，只能给它一个网址。放网址就要找地方托管，我按手头能用的挨个试过：先是 GitHub，再是 Catbox，运营账号 aozora_travel_and_food_diary 花了 15 分钟。"
        let box = try #require(boxes(AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: width, displayScale: 3))).first)
        let whole = box.string.string as NSString
        #expect(box.lines.count > 3)
        #expect(box.lines.allSatisfy { $0.origin.x == 0 && rightEdge($0) <= width + 0.02 })
        for index in 0..<(whole.length - 1) {
            let pair = whole.substring(with: NSRange(location: index, length: 2))
            guard pair.unicodeScalars.allSatisfy({ (0x4E00...0x9FFF).contains($0.value) }) else { continue }
            #expect(box.string.kern(at: index) == 0, "\(pair) is pulled apart by \(box.string.kern(at: index)) at \(width)")
        }
    }

    @Test func aFinishedParagraphNeverEndsWithOneCharacterAlone() throws {
        let sentence = "周末去海边走一圈，路上买两杯无糖的苏打水，回来以前把照片整理好再发给大家看"
        var moved = 0
        for count in 12...sentence.count {
            for width in [120, 200, 333] as [CGFloat] {
                let text = String(sentence.prefix(count))
                let style = AnswerStyle(width: width, displayScale: 3)
                let box = try #require(boxes(AnswerLayoutEngine.make(text, streaming: false, style: style)).first)
                let writing = try #require(boxes(AnswerLayoutEngine.make(text, streaming: true, style: style)).first)
                #expect(box.lines.count == writing.lines.count)
                #expect(box.lines.allSatisfy { rightEdge($0) <= width + 0.02 })
                if let last = writing.lines.last, writing.lines.count > 1, last.width < 1.4 * size { moved += 1 }
                guard box.lines.count > 1, let last = box.lines.last else { continue }
                #expect(last.width >= 1.85 * size, "\(text) at \(width) ends with \(last.width)")
            }
        }
        #expect(moved > 0)
    }

    @Test func twoMarksInARowTakeOneAndAHalfCharactersAndEnglishStandsAQuarterFromChinese() throws {
        func width(_ text: String) throws -> CGFloat {
            try #require(boxes(AnswerLayoutEngine.make(text, streaming: false, style: style)).first).widest
        }
        let one = try width("价价价价") / 4
        #expect(abs(try width("价，「价") - 3.5 * one) < 0.3)
        #expect(abs(try width("价，价") - 3 * one) < 0.3)
        let latin = try width("Mac")
        #expect(abs(try width("价Mac价") - (2 * one + latin + 0.5 * size)) < 0.3)
        #expect(abs(try width("价Mac价") - (try width("价 Mac 价"))) < 0.3)
    }

    @Test func spacingOnlyChangesHowItLooksNotTheWords() throws {
        let text = "价，「价」和Mac、`npm`都在"
        let box = try #require(boxes(AnswerLayoutEngine.make(text, streaming: false, style: style)).first)
        #expect(box.spoken == "价，「价」和Mac、npm都在")
    }

    @Test func headingsStepDownInThreeSizesWithMoreRoomAboveThanBelow() {
        let layout = AnswerLayoutEngine.make("开头\n# 一级\n文\n## 二级\n文\n### 三级\n文", streaming: false, style: style)
        let all = boxes(layout)
        let headings = all.filter(\.header)
        let sizes = [size + DesignTokens.Chat.answerTitleStep, size + DesignTokens.Chat.answerSectionStep, size]
        #expect(sizes == sizes.sorted(by: >) && Set(sizes).count == sizes.count)
        #expect(headings.count == sizes.count)
        for (heading, size) in zip(headings, sizes) {
            #expect(abs(heading.lineHeight - size * DesignTokens.Chat.answerHeadingLine) < 0.05)
        }
        for (index, box) in all.enumerated().dropFirst() {
            let gap = box.frame.minY - all[index - 1].frame.maxY
            #expect(abs(gap - (box.header ? DesignTokens.Chat.answerHeadingTop : DesignTokens.Chat.answerHeadingBottom)) < 0.01)
        }
    }

    @Test func theLastLineOfAHeadingKeepsAtLeastThreeCharacters() throws {
        let heading = "住哪里，以及为什么没有选最便宜的那一家旅馆"
        for width in stride(from: 200, through: 340, by: 7) as StrideThrough<CGFloat> {
            let box = try #require(boxes(AnswerLayoutEngine.make("## \(heading)", streaming: false, style: AnswerStyle(width: width, displayScale: 3))).first)
            guard box.lines.count > 1, let last = box.lines.last else { continue }
            #expect(last.width >= 2.9 * size, "at \(width) the last line is \(last.width) wide")
        }
    }

    @Test func listItemsKeepOneGapOneTextEdgeAndTheirNumbersLineUpOnTheRight() throws {
        let layout = AnswerLayoutEngine.make("8. 八\n\n9. 九\n10. 十\n   - 里面\n11. 十一", streaming: false, style: style)
        let all = boxes(layout)
        let signs = stride(from: 0, to: all.count, by: 2).map { all[$0] }
        let texts = stride(from: 1, to: all.count, by: 2).map { all[$0] }
        #expect(texts.map(\.spoken) == ["8. 八", "9. 九", "10. 十", "• 里面", "11. 十一"])
        for (upper, lower) in zip(texts, texts.dropFirst()) {
            #expect(abs(lower.frame.minY - upper.frame.maxY - DesignTokens.Chat.answerItemGap) < 0.01)
        }
        let outer = [0, 1, 2, 4]
        #expect(Set(outer.map { texts[$0].frame.minX }).count == 1)
        let numberEnds = outer.map { signs[$0].frame.maxX }
        #expect((numberEnds.max() ?? 0) - (numberEnds.min() ?? 0) < 0.01)
        #expect(abs(texts[3].frame.minX - texts[2].frame.minX - DesignTokens.Chat.answerItemColumn) < 0.01)
        #expect(signs.allSatisfy { $0.frame.minX >= 0 })
    }

    @Test func inlineCodeIsSmallerThanTheWordsAndOnlyItsTwoEndsAreRound() throws {
        let layout = AnswerLayoutEngine.make("订单页在 `https://www.odakyu-travel.co.jp/hakone/2027/detail.html` 里", streaming: false, style: AnswerStyle(width: 240, displayScale: 3))
        let box = try #require(boxes(layout).first)
        #expect(box.marks.count > 1)
        #expect(box.marks.map(\.starts) == [true] + Array(repeating: false, count: box.marks.count - 1))
        #expect(box.marks.map(\.ends) == Array(repeating: false, count: box.marks.count - 1) + [true])
        #expect(box.marks.allSatisfy { $0.rect.minX >= 0 && $0.rect.maxX <= 240.5 }, "\(box.marks.map(\.rect))")
        let code = (box.string.string as NSString).range(of: "odakyu")
        let font = box.string.attribute(NSAttributedString.Key(kCTFontAttributeName as String), at: code.location, effectiveRange: nil) as! CTFont
        #expect(CTFontGetSize(font) == size * DesignTokens.Chat.answerCodeShare)
    }

    private func font(_ string: NSAttributedString, at index: Int) -> CTFont {
        string.attribute(NSAttributedString.Key(kCTFontAttributeName as String), at: index, effectiveRange: nil) as! CTFont
    }

    private static let mixed = [
        "- 面包店在青葉ベーカリー南口店隔壁，烤箱坏了一个，师傅还没来修；店主打算 2031 年 6 月底换个新炉子，往后每天多烤一炉吐司。\n- 面包店在青葉ベーカリー南口店，店里很忙",
        "- 揉面的步骤很“老派”：Recipe 按面粉和发酵时间拆 batch，从不 `mix --all`；小号搅拌缸 5kg，架子上还有 rye-starter，Levain 优先放冷藏室醒。青葉ベーカリー",
        "- 店里目标很明确：做好吃的 原味吐司/Bagel 或 Sourdough 欧包，订单很多；3 月 28 日会收到青葉ベーカリー南口店的模具，正收拾货架。",
        "1. 黑麦面包，第一次发酵（35 分）做完，傍晚刚出炉，外皮“偏硬”，切和存都行，ベーカリー\n   - 缩进的一条：从那覇空港出发，边走边拍，**界面、对话框**和“拆开看”都要写进笔记 `边界.md` 里",
        "雨を避けるなら、14時半に出発します。途中の駅で乗り換えて、夕方までに宿へ着く予定です。\n\n> 引用里也有カレッジ，长长的一句话说到规矩、边界、拆开、对齐，还有验证来源。",
    ]

    @Test(arguments: [ChatFontChoice.system, .serif, .family("Georgia")], [0.8, 1, 1.5] as [CGFloat])
    func noLineOfAMixedAnswerIsDrawnPastTheSpaceItHas(face: ChatFontChoice, scale: CGFloat) {
        for (index, text) in Self.mixed.enumerated() {
            for width in stride(from: 260, through: 348, by: scale == 1 ? 1 : 4) as StrideThrough<CGFloat> {
                let layout = AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: width, bodyScale: scale, displayScale: 3, face: face))
                for box in boxes(layout) where !box.spoken.isEmpty {
                    let room = width - box.frame.minX
                    let whole = box.string.string as NSString
                    for line in box.lines {
                        let drawn = CTLineGetBoundsWithOptions(line.line, .useGlyphPathBounds).maxX
                        #expect(line.width <= room + 0.02 && drawn <= room + 0.5, "\(face.stored) text \(index) at \(width): \(line.width), drawn to \(drawn), has \(room): \(whole.substring(with: line.range))")
                    }
                    #expect(box.marks.allSatisfy { $0.rect.maxX <= room + 0.5 }, "\(face.stored) text \(index) at \(width) code reaches \(box.marks.map(\.rect.maxX)), has \(room)")
                }
            }
        }
    }

    @Test(arguments: [ChatFontChoice.system, .serif, .family("Georgia")])
    func everyCharacterIsDrawnWithTheFontItWasMeasuredWith(face: ChatFontChoice) {
        for text in Self.mixed {
            for box in boxes(AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: 300, displayScale: 3, face: face))) {
                let whole = box.string.string as NSString
                for run in box.lines.flatMap({ CTLineGetGlyphRuns($0.line) as! [CTRun] }) {
                    let range = CTRunGetStringRange(run)
                    let words = whole.substring(with: NSRange(location: range.location, length: range.length))
                    guard words.contains(where: { !$0.isWhitespace && $0 != "\u{200B}" }) else { continue }
                    let drawn = (CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName as String] as! CTFont
                    let given = font(box.string, at: range.location)
                    #expect(CTFontCopyPostScriptName(drawn) == CTFontCopyPostScriptName(given), "\(words) was given \(given) and drawn with \(drawn)")
                }
            }
        }
    }

    @Test(arguments: [ChatFontChoice.system, .serif])
    func aChineseSentenceWithAJapaneseNameKeepsOneFontForItsChineseCharacters(face: ChatFontChoice) throws {
        let text = "面包店在青叶ベーカリー南口店隔壁，烤箱坏了一个，按面粉和发酵时间分开"
        let box = try #require(boxes(AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: 300, displayScale: 3, face: face))).first)
        let whole = box.string.string as NSString
        var names: Set<String> = []
        for run in box.lines.flatMap({ CTLineGetGlyphRuns($0.line) as! [CTRun] }) {
            let range = CTRunGetStringRange(run)
            guard (range.location..<range.location + range.length).contains(where: { (0x4E00...0x9FFF).contains(whole.character(at: $0)) }) else { continue }
            names.insert(CTFontCopyPostScriptName((CTRunGetAttributes(run) as NSDictionary)[kCTFontAttributeName as String] as! CTFont) as String)
        }
        #expect(names.count == 1, "\(names)")
    }
}
