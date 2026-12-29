import Foundation
import Testing
@testable import HimawariCore

struct PickedWordsTests {
    private func picked(_ words: String, in shown: String, written: String) -> String? {
        let range = (shown as NSString).range(of: words)
        guard range.location != NSNotFound, let place = PickedWords.find(range, of: shown, in: written) else { return nil }
        return (written as NSString).substring(with: place.range)
    }

    @Test func wordsPickedOnScreenAreFoundInWhatWasWritten() {
        let written = "## 第三天\n\n- **早上**去[金阁寺](https://example.com/kin)，再坐巴士\n- 下午去岚山"
        let shown = "第三天\n•\t早上去金阁寺，再坐巴士\n•\t下午去岚山"
        #expect(picked("再坐巴士", in: shown, written: written) == "再坐巴士")
        #expect(picked("去岚山", in: shown, written: written) == "去岚山")
        #expect(picked("早上去", in: shown, written: written) == "早上**去")
        #expect(picked("金阁寺", in: shown, written: written) == "金阁寺")
    }

    @Test func theSameWordsTwiceAreFoundWhereTheyWerePicked() throws {
        let written = "先去**大阪**。\n\n再回大阪。"
        let shown = "先去大阪。\n再回大阪。"
        let second = (shown as NSString).range(of: "大阪", options: .backwards)
        let place = try #require(PickedWords.find(second, of: shown, in: written))
        #expect(place.from == (written as NSString).range(of: "大阪", options: .backwards).location)
    }

    @Test func aLinkAddressNeverStandsInForTheWordsAfterIt() {
        #expect(picked("tea", in: "see tips. tea first", written: "see [tips](https://tea.example). tea first") == "tea")
        #expect(picked("tea first", in: "see tips. tea first", written: "see [tips](https://tea.example). tea first") == "tea first")
    }

    @Test func wordsOfATableWhoseHeadersAreRepeatedAreStillFound() {
        let written = "| 站 | 票价 |\n| --- | --- |\n| 京都 | 560 |\n| 大阪 | 720 |"
        let shown = "站\n京都\n票价\n560\n站\n大阪\n票价\n720"
        #expect(picked("720", in: shown, written: written) == "720")
        #expect(picked("大阪", in: shown, written: written) == "大阪")
    }

    @Test func emojiAreNotCutInHalf() {
        #expect(picked("👩‍👩‍👧到了", in: "看👩‍👩‍👧到了", written: "看**👩‍👩‍👧**到了") == "👩‍👩‍👧**到了")
    }

    @Test func wordsThatWereNeverWrittenAreNotFound() {
        #expect(PickedWords.find(NSRange(location: 0, length: 1), of: "•\t早上", in: "- 早上") == nil)
        #expect(PickedWords.find(NSRange(location: 0, length: 0), of: "早上", in: "早上") == nil)
        #expect(PickedWords.find(NSRange(location: 0, length: 9), of: "早上", in: "早上") == nil)
    }

    @Test func thePlaceLeadsBackToTheWordsOnScreen() throws {
        let written = "- **早上**去[金阁寺](https://example.com/kin)，再坐巴士"
        let shown = "•\t早上去金阁寺，再坐巴士"
        let picked = (shown as NSString).range(of: "去金阁寺")
        let place = try #require(PickedWords.find(picked, of: shown, in: written))
        #expect(place.shown(in: shown, written: written) == picked)
        #expect(PickedWords(from: 900, until: 910).shown(in: shown, written: written) == nil)
    }

    @Test func thePickedWordsReadAsOnePlainLine() {
        let written = "**早上**去[金阁寺](https://example.com/kin)，\n再坐`205`路"
        let whole = PickedWords(from: 0, until: (written as NSString).length)
        #expect(whole.line(in: written) == "早上去金阁寺， 再坐205路")
        #expect(PickedWords(from: 5, until: 5).line(in: written) == nil)
        #expect(PickedWords(from: 0, until: 999).line(in: written) == nil)
    }

    @Test func wordsOfYourOwnMessageAreFoundPastItsTags() {
        let written = "<reply to=\"m1\"/>\nto a place\n\n<file name=\"a.pdf\" ref=\"r\" bytes=\"3\" kind=\"pdf\"/>"
        let place = PickedWords.find(NSRange(location: 3, length: 7), of: "to a place", in: written, body: "to a place")
        #expect(place.map { (written as NSString).substring(with: $0.range) } == "a place")
    }

    @Test(.timeLimit(.minutes(1))) func wordsAtTheEndOfAVeryLongAnswerAreFound() {
        let written = (0..<600).map { "- **第\($0)站**：到[站点\($0)](https://example.com/\($0))，停 \($0 % 9) 分钟" }.joined(separator: "\n")
        let shown = (0..<600).map { "•\t第\($0)站：到站点\($0)，停 \($0 % 9) 分钟" }.joined(separator: "\n")
        #expect(picked("第599站", in: shown, written: written) == "第599站")
    }
}
