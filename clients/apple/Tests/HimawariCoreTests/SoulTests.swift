import Foundation
import HimawariCore
import Testing

@Suite struct SoulTests {
    @Test func aPageOfWordsShowsEachBlockUnderItsOwnHeading() {
        let parts = SoulPart.parts(of: "说话\n先给结论。\n不客套。\n\n判断\n说实话。")
        #expect(parts == [
            SoulPart(heading: "说话", lines: ["先给结论。", "不客套。"]),
            SoulPart(heading: "判断", lines: ["说实话。"]),
        ])
    }

    @Test func aBlockThatStartsWithASentenceOrIsOneLineHasNoHeading() {
        #expect(SoulPart.parts(of: "先给结论。\n不客套。\n\n\n\n只有一行") == [
            SoulPart(heading: nil, lines: ["先给结论。", "不客套。"]),
            SoulPart(heading: nil, lines: ["只有一行"]),
        ])
        #expect(SoulPart.parts(of: "\n \n").isEmpty)
    }

    @Test func aDraftIsCountedTheWayTheServerCountsAndSaysHowMuchIsTooMuch() {
        #expect(SoulDraft(text: " 说真话👨‍👩‍👧 \n", maximumCharacters: 100).count == 8)
        #expect(SoulDraft(text: "一二三四五", maximumCharacters: 3).over == 2)
        #expect(!SoulDraft(text: "一二三四五", maximumCharacters: 3).canSave(over: ""))
        #expect(SoulDraft(text: "一二三", maximumCharacters: 3).canSave(over: "一二"))
        #expect(!SoulDraft(text: "一二三\n", maximumCharacters: 3).canSave(over: "一二三"))
        #expect(!SoulDraft(text: " \n", maximumCharacters: 3).canSave(over: "一二三"))
    }

    @Test func anAnswerCarriesWhatItChangedAndAnOlderServerSendsNothing() throws {
        func message(_ field: String) throws -> ThreadMessage {
            try JSONDecoder().decode(ThreadMessage.self, from: Data(#"{"messageId":"m1","sequence":2,"role":"agent","contentRef":"text:m1","status":"committed","runId":"run-1","committedAt":"2026-12-28T01:00:00Z"\#(field)}"#.utf8))
        }
        let notices = try message(#","soulNotices":[{"version":2,"current":true,"changes":[{"before":"旧","after":"新"}]}]"#).soulNotices
        #expect(notices == [SoulNotice(version: 2, current: true, changes: [SoulChange(before: "旧", after: "新")])])
        #expect(try message("").soulNotices.isEmpty)
    }

    @Test func onlyTheVersionInUseCanBeTakenBack() {
        #expect(SoulNotice(version: 2, current: true, changes: []).canUndo)
        #expect(!SoulNotice(version: 2, current: false, changes: []).canUndo)
        #expect(!SoulNotice(version: 1, current: true, changes: []).canUndo)
    }
}
