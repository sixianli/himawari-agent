import Foundation
import Testing

@testable import HimawariCore

@Suite struct FileViewKindTests {
    @Test(arguments: [
        ("周报.md", "text/markdown", FileViewKind.markdown),
        ("notes.md", "application/octet-stream", .markdown),
        ("静夜思.html", "text/html; charset=utf-8", .html),
        ("logo.svg", "image/svg+xml", .html),
        ("data.csv", "text/csv", .csv),
        ("load.py", "text/x-python", .text),
        ("config.json", "application/json", .json),
        ("config.json", "application/octet-stream", .json),
        ("events.jsonl", "", .json),
        ("main.swift", "", .text),
        ("屋顶.jpg", "image/jpeg", .image),
        ("季度报告.pdf", "application/pdf", .pdf),
        ("talk.m4a", "audio/mp4", .audio),
        ("clip.mov", "video/quicktime", .video),
        ("报告.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", .system),
        ("budget.xlsx", "", .system),
        ("deck.key", "application/octet-stream", .system),
    ])
    func classifiesEachKind(name: String, mediaType: String, expected: FileViewKind) {
        #expect(FileViewKind.classify(name: name, mediaType: mediaType) == expected)
    }

    @Test func aFileWithoutAnExtensionFallsBackToItsMediaTypeThenToTheSystemPreview() {
        #expect(FileViewKind.classify(name: "Makefile", mediaType: "text/plain") == .text)
        #expect(FileViewKind.classify(name: "blob", mediaType: "application/octet-stream") == .system)
        #expect(FileViewKind.classify(name: "blob", mediaType: "") == .system)
    }

    @Test func theServersKindDecidesOnlyWhenNothingElseDoes() {
        #expect(FileViewKind.classify(name: "blob", mediaType: "application/octet-stream", ownerKind: .code) == .text)
        #expect(FileViewKind.classify(name: "blob", mediaType: "application/octet-stream", ownerKind: .other) == .system)
        #expect(FileViewKind.classify(name: "a.md", mediaType: "text/markdown", ownerKind: .image) == .markdown)
    }

    @Test func onlyImagesAndPdfHideTheBarOnTap() {
        let hiding = FileViewKind.allCases.filter(\.hidesChromeOnTap)
        #expect(Set(hiding) == [.image, .pdf])
    }

    @Test func onlyMarkdownAndWebPagesOfferSource() {
        let toggling = FileViewKind.allCases.filter(\.hasSourceToggle)
        #expect(Set(toggling) == [.markdown, .html])
    }

    @Test func findingWordsInMarkdownAndJSONGoesThroughTheirSource() {
        #expect(Set(FileViewKind.allCases.filter(\.findsInSource)) == [.markdown, .json])
        #expect(FileViewKind.allCases.allSatisfy { !($0.findsInSource && $0.findsInPlace) })
    }

    @Test func onlyMarkdownAndWebPagesAskWhetherToShareAsPdf() {
        let asking = FileViewKind.allCases.filter(\.sharesAsPDF)
        #expect(Set(asking) == [.markdown, .html])
    }

    @Test func aSmallTextFileIsShownWhole() throws {
        let result = try #require(FileTextPreview.read(Data("你好 world".utf8)))
        #expect(result.text == "你好 world")
        #expect(!result.truncated)
        #expect(result.remainingBytes == 0)
    }

    @Test func aLargeTextFileShowsTheStartAndSaysHowMuchIsLeft() throws {
        let data = Data(String(repeating: "a", count: 5000).utf8)
        let result = try #require(FileTextPreview.read(data, limit: 1000))
        #expect(result.text.count == 1000)
        #expect(result.truncated)
        #expect(result.remainingBytes == 4000)
    }

    @Test func cuttingInsideACharacterDoesNotLoseTheWholePreview() throws {
        let data = Data(String(repeating: "中", count: 200).utf8)
        let result = try #require(FileTextPreview.read(data, limit: 302))
        #expect(result.text.count == 100)
        #expect(result.shownBytes == 300)
        #expect(result.truncated)
    }

    @Test func binaryDataIsNotText() {
        #expect(FileTextPreview.read(Data([0xff, 0xfe, 0xfd, 0xfc, 0xfb])) == nil)
    }

    @Test func parsesQuotedFieldsAndGuessesTheSeparator() {
        let rows = CSVRows.parse("name,note\n\"Li, Wei\",\"said \"\"hi\"\"\"\nBo,ok\n")
        #expect(rows == [["name", "note"], ["Li, Wei", "said \"hi\""], ["Bo", "ok"]])
        #expect(CSVRows.parse("a\tb\n1\t2") == [["a", "b"], ["1", "2"]])
    }

    @Test func anEmptyFileHasNoRows() {
        #expect(CSVRows.parse("").isEmpty)
    }
}
