#if canImport(PDFKit) && canImport(Vision)
import CoreGraphics
import CoreText
import Foundation
import HimawariCore
@testable import HimawariFiles
import ImageIO
import Testing
import UniformTypeIdentifiers

@Suite("[FILES] 读扫描件里的字")
struct ScannedDocumentTests {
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

    private func words(_ file: URL) async throws -> String? {
        guard case let .read(text) = try await DeviceFiles.aside({ try DocumentReader().words(in: file, isStopped: { false }) }) else { return nil }
        return PhotoSearch.folded(text)
    }

    @Test("扫描出来的 PDF 和图片，认图里的字")
    func documents() async throws {
        let scan = try picture("Boarding gate 42")
        #expect(try await words(try pdf("scan.pdf") { $0.draw(scan, in: CGRect(x: 0, y: 0, width: 1200, height: 800)) })?.contains("boardinggate42") == true)
        let file = place.appendingPathComponent("shot.png")
        let target = try #require(CGImageDestinationCreateWithURL(file as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, scan, nil)
        #expect(CGImageDestinationFinalize(target))
        #expect(try await words(file)?.contains("boardinggate42") == true)
    }
}
#endif
