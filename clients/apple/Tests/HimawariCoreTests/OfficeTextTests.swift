import Foundation
@testable import HimawariCore
import Testing

@Suite("[FILES] 读 Word、Excel、PPT 里的字")
struct OfficeTextTests {
    private func read(_ encoded: String, _ type: String) throws -> String? {
        OfficeText.read(try #require(Data(base64Encoded: encoded)), type: type)
    }

    @Test("Word 按段落读，拆开的字连起来，样式里的字不算")
    func word() throws {
        #expect(try read(Self.word, "docx") == "解约须提前 60 天\nA & B元")
    }

    @Test("Excel 读表名、文字和数，不把文字的编号当成数")
    func sheet() throws {
        let text = try #require(try read(Self.sheet, "xlsx"))
        for part in ["十二月", "房租", "水电", "98000", "备注"] { #expect(text.contains(part)) }
        #expect(!text.split(whereSeparator: \.isWhitespace).contains("0"))
    }

    @Test("PPT 按页的先后读，版式里的字不算")
    func slides() throws {
        #expect(try read(Self.slides, "pptx") == "第二页\n第十页")
    }

    @Test("[reverse] 不是压缩包、被截断、里面没有正文的，说读不出")
    func broken() throws {
        let whole = try #require(Data(base64Encoded: Self.word))
        #expect(OfficeText.read(Data("%PDF".utf8), type: "docx") == nil)
        #expect(OfficeText.read(whole.prefix(whole.count / 2), type: "docx") == nil)
        #expect(OfficeText.read(whole, type: "xlsx") == nil)
        for cut in stride(from: 0, to: whole.count, by: 7) { _ = OfficeText.read(whole.dropFirst(cut), type: "docx") }
    }

    #if canImport(Compression)
    @Test("压缩过的也读得出")
    func squeezed() throws {
        #expect(try read(Self.squeezed, "docx") == "解约须提前 60 天\nA & B元")
    }

    private static let squeezed = "UEsDBBQAAAAIAOmTnV0K1BiSrQAAABQBAAARAAAAd29yZC9kb2N1bWVudC54bWyzsa/IzVEoSy0qzszPs1Uy1DNQsrezKbdKyU8uzU3NK1EASucVW5XbKlUogcST8lMqQXQBmAgoAlEliUnFUFqh3KosMcdWKSc1rURJ385GHyarD1cN0WL3Yvni57uWvVy4+1n/hKedvWCVYGVIikCWWxUXJCan2ioVFKUWpxaVpSrZKZgZKDxdshJFhz7MRUg2OCqoJeYWWCs4qSkbGVgYGFtj0aEP85E+wst2AFBLAQIUAxQAAAAIAOmTnV0K1BiSrQAAABQBAAARAAAAAAAAAAAAAACAAQAAAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAQABAD8AAADcAAAAAAA="
    #endif

    private static let word = "UEsDBBQAAAAAAAAAIQDHHBc8CAAAAAgAAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbDxUeXBlcy8+UEsDBBQAAAAAAAAAIQAK1BiSFAEAABQBAAARAAAAd29yZC9kb2N1bWVudC54bWw8P3htbCB2ZXJzaW9uPSIxLjAiPz48dzpkb2N1bWVudCB4bWxuczp3PSJ4Ij48dzpib2R5Pjx3OnA+PHc6cFByPjx3OnRhYnM+PHc6dGFiIHc6dmFsPSJsZWZ0Ii8+PC93OnRhYnM+PC93OnBQcj48dzpyPjx3OnQ+6Kej57qm6aG75o+Q5YmNPC93OnQ+PC93OnI+PHc6cj48dzp0IHhtbDpzcGFjZT0icHJlc2VydmUiPiA2MCDlpKk8L3c6dD48L3c6cj48L3c6cD48dzpwPjx3OnI+PHc6dD5BICZhbXA7IEImIzIwODAzOzwvdzp0PjwvdzpyPjwvdzpwPjwvdzpib2R5Pjwvdzpkb2N1bWVudD5QSwMEFAAAAAAAAAAhAG9PODIRAAAAEQAAAA8AAAB3b3JkL3N0eWxlcy54bWw8dzp0Puagt+W8jzwvdzp0PlBLAQIUAxQAAAAAAAAAIQDHHBc8CAAAAAgAAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAAAAAAhAArUGJIUAQAAFAEAABEAAAAAAAAAAAAAAIABOQAAAHdvcmQvZG9jdW1lbnQueG1sUEsBAhQDFAAAAAAAAAAhAG9PODIRAAAAEQAAAA8AAAAAAAAAAAAAAIABfAEAAHdvcmQvc3R5bGVzLnhtbFBLBQYAAAAAAwADAL0AAAC6AQAAAAA="
    private static let sheet = "UEsDBBQAAAAAAAAAIQBFH8qhSwAAAEsAAAAPAAAAeGwvd29ya2Jvb2sueG1sPHdvcmtib29rPjxzaGVldHM+PHNoZWV0IG5hbWU9IuWNgeS6jOaciCIgc2hlZXRJZD0iMSIvPjwvc2hlZXRzPjwvd29ya2Jvb2s+UEsDBBQAAAAAAAAAIQDPBgxHTAAAAEwAAAAUAAAAeGwvc2hhcmVkU3RyaW5ncy54bWw8c3N0PjxzaT48dD7miL/np588L3Q+PC9zaT48c2k+PHI+PHQ+5rC0PC90Pjwvcj48cj48dD7nlLU8L3Q+PC9yPjwvc2k+PC9zc3Q+UEsDBBQAAAAAAAAAIQBz4T8CuAAAALgAAAAYAAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sPHdvcmtzaGVldD48c2hlZXREYXRhPjxyb3cgcj0iMSI+PGMgcj0iQTEiIHQ9InMiPjx2PjA8L3Y+PC9jPjxjIHI9IkIxIj48dj45ODAwMDwvdj48L2M+PC9yb3c+PHJvdyByPSIyIj48YyByPSJBMiIgdD0iaW5saW5lU3RyIj48aXM+PHQ+5aSH5rOoPC90PjwvaXM+PC9jPjwvcm93Pjwvc2hlZXREYXRhPjwvd29ya3NoZWV0PlBLAQIUAxQAAAAAAAAAIQBFH8qhSwAAAEsAAAAPAAAAAAAAAAAAAACAAQAAAAB4bC93b3JrYm9vay54bWxQSwECFAMUAAAAAAAAACEAzwYMR0wAAABMAAAAFAAAAAAAAAAAAAAAgAF4AAAAeGwvc2hhcmVkU3RyaW5ncy54bWxQSwECFAMUAAAAAAAAACEAc+E/ArgAAAC4AAAAGAAAAAAAAAAAAAAAgAH2AAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sUEsFBgAAAAADAAMAxQAAAOQBAAAAAA=="
    private static let slides = "UEsDBBQAAAAAAAAAIQC9dlvHOQAAADkAAAAWAAAAcHB0L3NsaWRlcy9zbGlkZTEwLnhtbDxwOnNsZD48YTpwPjxhOnI+PGE6dD7nrKzljYHpobU8L2E6dD48L2E6cj48L2E6cD48L3A6c2xkPlBLAwQUAAAAAAAAACEAeAlRAjkAAAA5AAAAFQAAAHBwdC9zbGlkZXMvc2xpZGUyLnhtbDxwOnNsZD48YTpwPjxhOnI+PGE6dD7nrKzkuozpobU8L2E6dD48L2E6cj48L2E6cD48L3A6c2xkPlBLAwQUAAAAAAAAACEAxXQj5TYAAAA2AAAAIQAAAHBwdC9zbGlkZUxheW91dHMvc2xpZGVMYXlvdXQxLnhtbDxwOnNsZD48YTpwPjxhOnI+PGE6dD7niYjlvI88L2E6dD48L2E6cj48L2E6cD48L3A6c2xkPlBLAQIUAxQAAAAAAAAAIQC9dlvHOQAAADkAAAAWAAAAAAAAAAAAAACAAQAAAABwcHQvc2xpZGVzL3NsaWRlMTAueG1sUEsBAhQDFAAAAAAAAAAhAHgJUQI5AAAAOQAAABUAAAAAAAAAAAAAAIABbQAAAHBwdC9zbGlkZXMvc2xpZGUyLnhtbFBLAQIUAxQAAAAAAAAAIQDFdCPlNgAAADYAAAAhAAAAAAAAAAAAAACAAdkAAABwcHQvc2xpZGVMYXlvdXRzL3NsaWRlTGF5b3V0MS54bWxQSwUGAAAAAAMAAwDWAAAATgEAAAAA"
}
