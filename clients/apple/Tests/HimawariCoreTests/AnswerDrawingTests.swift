import Foundation
import Testing
@testable import HimawariCore

@Suite struct AnswerDrawingTests {
    private static let moon = AnswerDrawing(caption: "月相", source: "moon.html")

    private static func web(_ id: String, _ name: String, path: String? = nil) -> MessageFile {
        MessageFile(fileId: id, name: name, kind: .web, mediaType: "text/html", sizeBytes: 10, path: path)
    }

    @Test func aPictureStandsWhereTheAnswerPutsIt() {
        #expect(AnswerMarkdown.blocks("月亮自己不发光。\n\n![月相](moon.html)\n\n拖到对面就是满月。") == [
            .paragraph("月亮自己不发光。"), .drawing(Self.moon), .paragraph("拖到对面就是满月。"),
        ])
        #expect(AnswerMarkdown.blocks("看这张：![月相](moon.html) 拖一拖") == [
            .paragraph("看这张："), .drawing(Self.moon), .paragraph("拖一拖"),
        ])
    }

    @Test func aPictureBetweenStepsKeepsTheirNumbers() {
        #expect(AnswerMarkdown.blocks("1. 先看\n\n   ![月相](moon.html)\n\n2. 再拖") == [
            .list([AnswerListItem(.number(1), "先看")]), .drawing(Self.moon), .list([AnswerListItem(.number(2), "再拖")]),
        ])
    }

    @Test(arguments: [
        ("![a](<my moon.html>)", "my moon.html"),
        ("![a](moon%20one.html \"标题\")", "moon%20one.html"),
        ("![a](moon (1).html)", "moon (1).html"),
        ("![a](sandbox:/work/moon.html)", "sandbox:/work/moon.html"),
    ])
    func theWaysOfWritingAFileAreAllRead(line: String, source: String) {
        #expect(AnswerMarkdown.blocks(line) == [.drawing(AnswerDrawing(caption: "a", source: source))])
    }

    @Test(arguments: ["![a](https://example.com/a.png)", "![a](data:image/png;base64,AAAA)", "![a](//example.com/a.png)", "写法是 `![a](b.html)`", "太好了![笑]", "```\n![a](b.html)\n```"])
    func whatIsNotAFileOfHersIsNeverAPicture(text: String) {
        #expect(!AnswerMarkdown.blocks(text).contains { if case .drawing = $0 { true } else { false } })
    }

    @Test(arguments: ["看图\n\n!", "看图\n\n![", "看图\n\n![月", "看图\n\n![月相]", "看图\n\n![月相](", "看图\n\n![月相](moon.ht"])
    func aHalfWrittenPictureNeverShowsItsMarks(text: String) {
        #expect(AnswerMarkdown.blocks(text, streaming: true) == [.paragraph("看图")])
    }

    @Test func aFinishedPictureShowsWhileTheRestIsWritten() {
        #expect(AnswerMarkdown.blocks("![月相](moon.html)", streaming: true) == [.drawing(Self.moon)])
        #expect(AnswerMarkdown.blocks("太好了!", streaming: true) == [.paragraph("太好了!")])
    }

    @Test func aPictureFindsItsFileByPlaceThenByName() {
        let day = Self.web("1", "index.html", path: "day/index.html")
        let night = Self.web("2", "index.html", path: "night/index.html")
        #expect(AnswerDrawing(caption: "", source: "./night/index.html").file(in: [day, night]) == night)
        #expect(AnswerDrawing(caption: "", source: "/work/day/index.html").file(in: [day, night]) == day)
        #expect(AnswerDrawing(caption: "", source: "index.html").file(in: [day, night]) == nil)
        #expect(AnswerDrawing(caption: "", source: "index.html").file(in: [day]) == day)
        #expect(AnswerDrawing(caption: "", source: "my%20moon.html").file(in: [Self.web("3", "my moon.html")])?.fileId == "3")
        #expect(AnswerDrawing(caption: "", source: "x.html").file(in: [day]) == nil)
    }

    @Test func onlyPagesAndImagesAreDrawn() {
        let sheet = MessageFile(fileId: "s", name: "a.csv", kind: .data, mediaType: "text/csv", sizeBytes: 1)
        #expect(AnswerDrawing(caption: "", source: "a.csv").file(in: [sheet]) == nil)
        let picture = MessageFile(fileId: "p", name: "a.svg", kind: .image, mediaType: "image/svg+xml", sizeBytes: 1)
        #expect(AnswerDrawing(caption: "", source: "a.svg").file(in: [picture]) == picture)
    }

    @Test func aFileFromAnOlderServerStillReads() throws {
        let old = #"{"fileId":"1","name":"a.html","kind":"web","mediaType":"text/html","sizeBytes":1,"version":1}"#
        #expect(try JSONDecoder().decode(MessageFile.self, from: Data(old.utf8)).path == nil)
    }
}

@Suite struct DrawingFitTests {
    @Test func aPageIsAsTallAsWhatIsOnIt() {
        var fit = DrawingFit(start: 240, tallest: 700)
        let change1 = fit.measured(content: 310.4, frame: 240)
        #expect(change1)
        #expect(fit.height == 311)
        let change2 = fit.measured(content: 311, frame: 311)
        #expect(!change2)
        let change3 = fit.measured(content: 200, frame: 311)
        #expect(change3)
        #expect(fit.height == 200)
    }

    @Test func aPageThatGrowsWithItsFrameStopsGrowing() {
        var fit = DrawingFit(start: 240, tallest: 700)
        let change4 = fit.measured(content: 256, frame: 240)
        #expect(change4)
        let change5 = fit.measured(content: 272, frame: 256)
        #expect(!change5)
        let change6 = fit.measured(content: 288, frame: 272)
        #expect(!change6)
        #expect(fit.height == 256)
    }

    @Test func whatOpensLaterStillMakesRoom() {
        var fit = DrawingFit(start: 240, tallest: 700)
        fit.measured(content: 300, frame: 240)
        fit.measured(content: 300, frame: 300)
        let change7 = fit.measured(content: 420, frame: 300)
        #expect(change7)
        #expect(fit.height == 420)
    }

    @Test func aVeryLongPageIsCutAndSaysSo() {
        var fit = DrawingFit(start: 240, tallest: 700)
        let change8 = fit.measured(content: 3000, frame: 240)
        #expect(change8)
        #expect(fit.height == 700)
        #expect(fit.isCut)
    }

    @Test func aPageWithNoHeightOfItsOwnKeepsTheFirstFrame() {
        var fit = DrawingFit(start: 240, tallest: 700)
        let change9 = fit.measured(content: 0, frame: 240)
        #expect(!change9)
        let change10 = fit.measured(content: .nan, frame: 240)
        #expect(!change10)
        #expect(fit.height == 240)
    }
}

@Suite struct DrawingSeatsTests {
    @Test func theOneAwayLongestGivesUpItsSeatFirst() {
        var seats = DrawingSeats(limit: 2)
        let first = seats.sit("a", onScreen: ["a"], pictured: [])
        #expect(first == .free)
        let second = seats.sit("b", onScreen: ["a", "b"], pictured: ["a"])
        #expect(second == .free)
        let third = seats.sit("c", onScreen: ["a", "c"], pictured: ["a", "b"])
        #expect(third == .takes(from: "b"))
        #expect(seats.taken == ["a", "c"])
        #expect(seats.away(from: ["c"]) == ["a"])
    }

    @Test func whenAllAreOnScreenTheOldestWithAPictureGivesItUpAndTheNewestNever() {
        var seats = DrawingSeats(limit: 1)
        let first = seats.sit("a", onScreen: ["a"], pictured: [])
        #expect(first == .free)
        let second = seats.sit("b", onScreen: ["a", "b"], pictured: ["a"])
        #expect(second == .takes(from: "a"))
        let again = seats.sit("b", onScreen: ["a", "b"], pictured: ["a"])
        #expect(again == .free)
    }

    @Test func oneOnScreenThatHasNoPictureYetKeepsItsSeatAndTheNextWaits() {
        var seats = DrawingSeats(limit: 1)
        let first = seats.sit("a", onScreen: ["a", "b"], pictured: [])
        #expect(first == .free)
        let early = seats.sit("b", onScreen: ["a", "b"], pictured: [])
        #expect(early == .wait)
        #expect(seats.taken == ["a"])
        let later = seats.sit("b", onScreen: ["a", "b"], pictured: ["a"])
        #expect(later == .takes(from: "a"))
        #expect(seats.taken == ["b"])
    }
}

@Suite struct DrawingPageTests {
    @Test func aPageMayLoadNothingFromOutside() {
        let page = DrawingPage(Data("<p>月</p>".utf8), isVector: false)
        #expect(page.headers["Content-Type"] == "text/html; charset=utf-8")
        let policy = page.headers["Content-Security-Policy"] ?? ""
        #expect(policy.hasPrefix("default-src 'none'"))
        #expect(!policy.contains("http") && !policy.contains("*") && !policy.contains("'self'"))
    }

    @Test func aPageThatSaysItsCharsetIsSentAsItIs() {
        let data = Data("<meta charset=gbk><p>\u{6708}</p>".utf8)
        let page = DrawingPage(data, isVector: false)
        #expect(page.body == data)
        #expect(page.charset == nil)
    }

    @Test func aVectorPictureFillsTheWidthWithoutItsFileHeader() {
        let page = DrawingPage(Data("<?xml version=\"1.0\"?><!DOCTYPE svg><svg width=\"10\"/>".utf8), isVector: true)
        let html = String(decoding: page.body, as: UTF8.self)
        #expect(html.contains("<body><svg width=\"10\"/></body>"))
        #expect(!html.contains("<?xml"))
    }

    @Test func aPictureOfOneColorIsBlankAndOneWithALineIsNot() {
        var pixels = [UInt8](repeating: 250, count: 400)
        #expect(BlankPicture.isBlank(pixels, bytesPerPixel: 4))
        pixels[200] = 30
        #expect(!BlankPicture.isBlank(pixels, bytesPerPixel: 4))
        #expect(BlankPicture.isBlank([], bytesPerPixel: 4))
    }

    @Test func copiedWordsNameThePictureInsteadOfItsFile() {
        #expect(AnswerMarkdown.namingPictures("看：![月相](moon.html) 拖\n`![a](b.html)`") == "看： 月相 拖\n`![a](b.html)`")
    }
}
