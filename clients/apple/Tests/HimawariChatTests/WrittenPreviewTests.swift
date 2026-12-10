import Foundation
import Testing
@testable import HimawariChat

@MainActor
struct WrittenPreviewTests {
    private let start = Date(timeIntervalSinceReferenceDate: 800_000_000)

    @Test func aWebPageBeingWrittenShowsItsWordsNotItsMarkup() {
        let page = "<html><head><style>h1{color:red}</style></head><body><h1>大阪</h1><p>周六 &amp; 周日</p><p>黑门市"
        #expect(WrittenPreview.readable(page, name: "大阪.html") == "大阪\n周六 & 周日\n黑门市")
    }

    @Test func aHalfWrittenTagAtTheEndIsNotShown() {
        #expect(WrittenPreview.readable("<p>难波</p><h2 class=\"da", name: "a.htm") == "难波")
    }

    @Test func plainTextAndMarkdownAreShownAsWritten() {
        let notes = "# 大阪\n- <b>不是网页</b>"
        #expect(WrittenPreview.readable(notes, name: "大阪.md") == notes)
    }

    @Test func aVeryLongFileShowsItsLatestPart() {
        let long = String(repeating: "a", count: 40_000) + "最后"
        let shown = WrittenPreview.readable(long, name: "a.txt")
        #expect(shown.hasPrefix("…"))
        #expect(shown.hasSuffix("最后"))
        #expect(shown.count == 30_001)
    }

    @Test func theCardSaysItIsWritingThenHowMuchThenHowLong() {
        #expect(WritingFileCard.meta(writtenBytes: 12_800, since: start, now: start.addingTimeInterval(83)) == [L.text("process.file.writing"), L.format("process.written", "13 KB"), "1:23"].joined(separator: " · "))
        #expect(WritingFileCard.meta(writtenBytes: nil, since: start, now: start.addingTimeInterval(3)) == L.text("process.file.writing"))
    }
}
