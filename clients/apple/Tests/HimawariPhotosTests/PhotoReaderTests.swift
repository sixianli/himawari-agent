#if canImport(Vision)
import CoreGraphics
import CoreText
import Foundation
import HimawariCore
@testable import HimawariPhotos
import Testing

@Suite("[PHOTOS] 从图里认字和画面")
struct PhotoReaderTests {
    private func picture(_ lines: [String]) throws -> CGImage {
        let size = CGSize(width: 1400, height: 200 + lines.count * 160)
        let context = try #require(CGContext(
            data: nil,
            width: Int(size.width),
            height: Int(size.height),
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        context.fill(CGRect(origin: .zero, size: size))
        let font = CTFontCreateUIFontForLanguage(.system, 72, nil) ?? CTFontCreateWithName("Helvetica" as CFString, 72, nil)
        for (index, line) in lines.enumerated() {
            let text = NSAttributedString(string: line, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
            context.textPosition = CGPoint(x: 80, y: size.height - CGFloat(180 + index * 160))
            CTLineDraw(CTLineCreateWithAttributedString(text), context)
        }
        return try #require(context.makeImage())
    }

    private func words(_ lines: [String], preferred: String) async throws -> String {
        PhotoSearch.folded(try await PhotoReader.read(try picture(lines), preferredLanguages: [preferred]).text)
    }

    @Test("中文、日文、英文的截屏都认得出")
    func reads() async throws {
        #expect(try await words(["航班延误通知"], preferred: "zh-Hans-JP").contains("航班延误通知"))
        #expect(try await words(["予約番号のお知らせ"], preferred: "ja-JP").contains("予約番号のお知らせ"))
        #expect(try await words(["Boarding gate 42"], preferred: "en-US").contains("boardinggate42"))
    }

    @Test("同时要认的图比处理器核数多，也都认得完，不会互相等死")
    func manyAtOnce() async throws {
        let many = ProcessInfo.processInfo.activeProcessorCount * 2
        let image = try picture(["Boarding gate 42"])
        let read = try await withThrowingTaskGroup(of: String.self) { group in
            for _ in 0 ..< many {
                group.addTask { PhotoSearch.folded(try await PhotoReader.read(image, preferredLanguages: ["en-US"]).text) }
            }
            var done: [String] = []
            for try await words in group { done.append(words) }
            return done
        }
        #expect(read.count == many)
        #expect(read.allSatisfy { $0.contains("boardinggate42") })
    }

    @Test("[reverse] 没有字的图不编出字来")
    func blank() async throws {
        #expect(try await PhotoReader.read(try picture([])).text.isEmpty)
    }

    @Test("画面的名字从系统当场取，认出来的都在里面")
    func scenes() async throws {
        let names = Set(try await PhotoReader.sceneNames())
        #expect(!names.isEmpty)
        let seen = try await PhotoReader.read(try picture(["Receipt", "Coffee 450", "Total 450"])).scenes
        #expect(seen.keys.allSatisfy(names.contains))
    }
}
#endif
