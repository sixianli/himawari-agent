import Foundation
import Testing
@testable import HimawariCore

struct TableFitTests {
    private let bubble: CGFloat = 333

    private func words(_ text: String, size: CGFloat) -> [TableWord] {
        text.split(separator: "/", omittingEmptySubsequences: true).map { word in
            let width = word.unicodeScalars.reduce(CGFloat(0)) { $0 + ($1.value < 0x2000 ? size * 0.6 : size) }
            return TableWord(width: width, space: word == " ")
        }
    }

    private func shape(_ rows: [[String]], width: CGFloat, size: CGFloat = 15) -> TableShape {
        TableFit.shape(cells: rows.map { $0.map { words($0, size: size) } }, width: width, lineHeight: size * 1.45, gap: 16, labelGap: 12)
    }

    private let phrases = [
        ["部分", "意思"],
        ["ぶっちゃけ", "口语，/等于/“坦白/说”/“说/真的”。"],
        ["日本/人の/自分/も", "“身为/日本人/的/我/自己/也”。"],
        ["こんな/ヤバい/連中/の/国", "“这种/危险/离谱/家伙/的/国家”。"],
    ]

    private let laptops = [
        ["型号", "屏幕", "内存", "重量", "续航", "适合/谁"],
        ["轻薄/款/ /A", "13.6/ /英寸，/亮度/够/在/窗边/用", "16/ /GB，/买/后/不能/加", "1.24/ /kg", "看/视频/约/ /15/ /小时", "每天/背着/走，/主要/写/代码、/开会/的/人"],
    ]

    @Test func aTwoColumnTableWithLongCellsStaysATableAsWideAsTheBubbleAndNoWider() throws {
        guard case let .columns(widths) = shape(phrases, width: bubble) else {
            Issue.record("not a table")
            return
        }
        #expect(widths.count == 2)
        #expect(widths.reduce(0, +) + 16 <= bubble)
        #expect(widths[0] >= 75)
    }

    @Test func aTableThatFitsKeepsEachColumnAsWideAsItsLongestCell() {
        let trains = [["出发", "到达"], ["9:30", "12:03"]]
        #expect(shape(trains, width: bubble) == .columns([36, 45]))
    }

    @Test func columnsSqueezedIntoStripsBecomeRecordsWithTheirNamesBesideTheValues() {
        #expect(shape(laptops, width: bubble) == .records(labelWidth: 45))
    }

    @Test func theSameTableIsATableAgainWhenThereIsRoom() {
        guard case let .columns(widths) = shape(laptops, width: 900) else {
            Issue.record("not a table")
            return
        }
        #expect(widths.reduce(0, +) + 16 * 5 <= 900)
    }

    @Test func aWordWiderThanTheRoomLeftForItTurnsTheTableIntoRecords() {
        let link = [["名字", "地址"], ["官网", "https:jr-central.co.jp:global:zh:timetable"]]
        #expect(shape(link, width: 300) == .records(labelWidth: nil))
    }

    @Test func atTheLargestTextSizeColumnNamesGoAboveTheValues() {
        #expect(shape(phrases, width: 274, size: 49) == .records(labelWidth: nil))
    }

    @Test func columnNamesMoveAboveTheValuesWhenTheyWouldSqueezeTheValuesIntoStrips() {
        #expect(shape(laptops, width: 300, size: 40) == .records(labelWidth: nil))
    }

    @Test func aSingleColumnNeverLeavesTheTable() {
        #expect(shape([["地址"], ["https:jr-central.co.jp:global:zh:timetable"]], width: 100) == .columns([100]))
    }

    @Test func linesBreakOnlyBetweenWordsAndNeverStartWithTheSpaceBetweenThem() {
        let line = [TableWord(width: 40, space: false), TableWord(width: 5, space: true), TableWord(width: 40, space: false), TableWord(width: 30, space: false)]
        #expect(TableFit.lines(line, within: 85) == [0..<3, 3..<4])
        #expect(TableFit.lines(line, within: 40) == [0..<2, 2..<3, 3..<4])
        #expect(TableFit.lines([], within: 40) == [])
    }

    @Test func punctuationStaysWithTheWordItBelongsTo() {
        #expect(TableFit.unbroken(["“", "坦白", "说", "”", "，", "等于", "（", "之前", "）", "。"]) == ["“坦白", "说”，", "等于", "（之前）。"])
        #expect(TableFit.unbroken(["14", ",", "000", " ", "日元"]) == ["14,000", " ", "日元"])
        #expect(TableFit.unbroken([]) == [])
    }
}
