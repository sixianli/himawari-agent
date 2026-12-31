#if canImport(PDFKit) && canImport(Vision)
import CoreGraphics
import CoreText
import Foundation
import HimawariCore
@testable import HimawariFiles
import ImageIO
import Testing
import UniformTypeIdentifiers

@Suite("[FILES] 读文件里的字")
struct DocumentReaderTests {
    private let place = FileManager.default.temporaryDirectory.appendingPathComponent("documents-\(UUID().uuidString)", isDirectory: true)

    init() throws {
        try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    }

    private func write(_ line: String, in context: CGContext, height: CGFloat) {
        let font = CTFontCreateUIFontForLanguage(.system, 60, nil) ?? CTFontCreateWithName("Helvetica" as CFString, 60, nil)
        let text = NSAttributedString(string: line, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
        context.textPosition = CGPoint(x: 80, y: height - 200)
        CTLineDraw(CTLineCreateWithAttributedString(text), context)
    }

    private func picture(_ line: String) throws -> CGImage {
        let context = try #require(CGContext(
            data: nil, width: 1200, height: 800, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 1200, height: 800))
        write(line, in: context, height: 800)
        return try #require(context.makeImage())
    }

    private func pdf(_ name: String, _ draw: (CGContext) throws -> Void) throws -> URL {
        let file = place.appendingPathComponent(name)
        var box = CGRect(x: 0, y: 0, width: 1200, height: 800)
        let context = try #require(CGContext(file as CFURL, mediaBox: &box, nil))
        context.beginPDFPage(nil)
        try draw(context)
        context.endPDFPage()
        context.closePDF()
        return file
    }

    private func words(_ file: URL, isStopped: @escaping @Sendable () -> Bool = { false }) async throws -> String? {
        guard case let .read(text) = try await DeviceFiles.aside({ try DocumentReader().words(in: file, isStopped: isStopped) }) else { return nil }
        return PhotoSearch.folded(text)
    }

    @Test("PDF 里的字读得出；扫描出来的 PDF 和图片，认图里的字")
    func documents() async throws {
        #expect(try await words(try pdf("typed.pdf") { write("解约须提前六十天", in: $0, height: 800) })?.contains("解约须提前六十天") == true)
        let scan = try picture("Boarding gate 42")
        #expect(try await words(try pdf("scan.pdf") { $0.draw(scan, in: CGRect(x: 0, y: 0, width: 1200, height: 800)) })?.contains("boardinggate42") == true)
        let file = place.appendingPathComponent("shot.png")
        let target = try #require(CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, scan, nil)
        #expect(CGImageDestinationFinalize(target))
        #expect(try await words(file)?.contains("boardinggate42") == true)
    }

    @Test("不是 UTF-8 的文字也读得出，网页只留字")
    func encodings() async throws {
        let japanese = place.appendingPathComponent("トーク.txt")
        try #require("[LINE] 田中さんとのトーク履歴です。明日は十時に駅前で会いましょう。".data(using: .shiftJIS)).write(to: japanese)
        #expect(try await words(japanese)?.contains("駅前") == true)
        let page = place.appendingPathComponent("a.html")
        try Data("<p class=\"secret\">房租 98000</p>".utf8).write(to: page)
        #expect(try await words(page) == "房租98000")
    }

    @Test("[reverse] 坏掉的 PDF 说读不出；读到一半被叫停就不算读过；文件不在就报错")
    func refusals() async throws {
        let broken = place.appendingPathComponent("broken.pdf")
        try Data("not a pdf".utf8).write(to: broken)
        #expect(try await words(broken) == nil)
        let typed = try pdf("typed.pdf") { write("a", in: $0, height: 800) }
        await #expect(throws: CancellationError.self) { try await words(typed, isStopped: { true }) }
        await #expect(throws: (any Error).self) { try await words(place.appendingPathComponent("gone.txt")) }
    }

    @Test("哪些能读字、哪些只能按名字找、哪些本来就没字，按系统的文件类型分")
    func kinds() throws {
        for name in ["a.pdf", "a.docx", "a.XLSX", "a.txt", "a.csv", "a.heic"] { try Data("x".utf8).write(to: place.appendingPathComponent(name)) }
        for name in ["b.doc", "b.numbers"] { try Data("x".utf8).write(to: place.appendingPathComponent(name)) }
        for name in ["c.mp4", "c.zip"] { try Data("x".utf8).write(to: place.appendingPathComponent(name)) }
        let listing = try FolderListing.read("f", root: place, until: .now + .seconds(5))
        for file in listing.files {
            let kind = DocumentReader().contents(of: file)
            switch file.address.name.first {
            case "a": #expect(kind == .readable, "\(file.address.name)")
            case "b": #expect(kind == .hidden, "\(file.address.name)")
            default: #expect(kind == .wordless, "\(file.address.name)")
            }
        }
        #expect(listing.files.count == 10)
    }
}
#endif
