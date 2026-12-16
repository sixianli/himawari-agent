import Foundation
import Testing

@testable import HimawariCore

@Suite struct MessageFilesTests {
    private func decode(_ json: String) throws -> ThreadMessage {
        try JSONDecoder().decode(ThreadMessage.self, from: Data(json.utf8))
    }

    private let base = #""messageId":"m1","sequence":3,"role":"agent","contentRef":"text:m1","status":"committed","committedAt":"2026-11-30T01:00:00Z""#

    @Test func readsTheFilesUnderAnAnswerInOrder() throws {
        let message = try decode("""
        {\(base),"files":[
          {"fileId":"f1","name":"snake.html","kind":"web","mediaType":"text/html","sizeBytes":5120},
          {"fileId":"f2","name":"说明.md","kind":"document","mediaType":"text/markdown","sizeBytes":300}]}
        """)
        #expect(message.files.map(\.name) == ["snake.html", "说明.md"])
        #expect(message.files.map(\.playsInWebView) == [true, false])
        #expect(message.files.map(\.version) == [1, 1])
    }

    @Test func onlyAFileWithEarlierVersionsOffersItsChanges() throws {
        let message = try decode("""
        {\(base),"files":[
          {"fileId":"f3","name":"yard.html","kind":"web","mediaType":"text/html","sizeBytes":5120,"version":3},
          {"fileId":"f4","name":"new.md","kind":"document","mediaType":"text/markdown","sizeBytes":300,"version":1}]}
        """)
        #expect(message.files.map(\.version) == [3, 1])
        #expect(message.files.map(\.hasEarlierVersions) == [true, false])
    }

    @Test func anUnknownKindStillShowsAsAFile() throws {
        let message = try decode("""
        {\(base),"files":[{"fileId":"f1","name":"a.xyz","kind":"hologram","mediaType":"application/x","sizeBytes":1}]}
        """)
        #expect(message.files.first?.kind == .other)
    }

    @Test func aMessageWithoutFilesOrWithBrokenFilesStillDecodes() throws {
        #expect(try decode("{\(base)}").files.isEmpty)
        #expect(try decode(#"{\#(base),"files":"nope"}"#).files.isEmpty)
    }

    @Test func onlyHtmlPlaysInsideTheApp() {
        let page = MessageFile(fileId: "f", name: "a.html", kind: .web, mediaType: "text/html; charset=utf-8", sizeBytes: 1)
        let image = MessageFile(fileId: "g", name: "a.svg", kind: .image, mediaType: "image/svg+xml", sizeBytes: 1)
        #expect(page.playsInWebView)
        #expect(!image.playsInWebView)
    }
}
