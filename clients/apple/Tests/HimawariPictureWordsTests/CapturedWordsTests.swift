#if canImport(Vision) && canImport(CoreText)
import CoreGraphics
import CoreText
import Foundation
@testable import HimawariCore
import Testing

@Suite struct CapturedWordsTests {
    private func paper(_ rows: [String], width: Int = 1200, height: Int = 900) throws -> CGImage {
        let context = try #require(CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        context.setFillColor(gray: 1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let font = CTFontCreateWithName("PingFang SC" as CFString, 56, nil)
        for (index, row) in rows.enumerated() {
            let text = NSAttributedString(string: row, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
            context.textPosition = CGPoint(x: 80, y: height - 140 - index * 200)
            CTLineDraw(CTLineCreateWithAttributedString(text), context)
        }
        return try #require(context.makeImage())
    }

    @Test func chineseAndJapaneseLabelsAreReadWhereTheyStand() async throws {
        let picture = try #require(CapturedPicture(paper(["无线网密码", "暗証番号", "sunflower2027"]), takenAt: Date()))
        let lines = try await picture.readWords()
        let password = try #require(lines.first { $0.text.contains("密码") })
        let pin = try #require(lines.first { $0.text.contains("番号") })
        let word = try #require(lines.first { $0.text.contains("sunflower2027") })
        #expect(password.y < pin.y && pin.y < word.y)
        #expect((40 ... 120).contains(password.x))
        #expect((60 ... 160).contains(password.y))
    }

    @Test func aPhoneHeldSidewaysStillSendsWordsThatStandUp() async throws {
        let upright = try paper(["无线网密码"], width: 1600, height: 900)
        let onItsSide = try #require(CapturedPicture.asSeen(upright, aspect: 1600.0 / 900, levelAt: 180))
        #expect((onItsSide.width, onItsSide.height) == (900, 1600))
        let seen = try #require(CapturedPicture.asSeen(onItsSide, aspect: 900.0 / 1600, levelAt: 0))
        #expect((seen.width, seen.height) == (1600, 900))
        let picture = try #require(CapturedPicture(seen, takenAt: Date()))
        let word = try #require(try await picture.readWords().first { $0.text.contains("密码") })
        #expect(word.x < 200 && word.y < 200)
    }
}
#endif
