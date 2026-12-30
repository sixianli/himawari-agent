#if canImport(Vision) && canImport(CoreText)
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Testing
@testable import HimawariCore

@Suite struct CapturedPictureTests {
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

    private func shade(_ jpeg: Data, x: Int, y: Int) throws -> UInt8 {
        let source = try #require(CGImageSourceCreateWithData(jpeg as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        var pixel: [UInt8] = [0]
        let context = try #require(CGContext(
            data: &pixel,
            width: 1,
            height: 1,
            bitsPerComponent: 8,
            bytesPerRow: 1,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ))
        context.draw(image, in: CGRect(x: -x, y: y + 1 - image.height, width: image.width, height: image.height))
        return pixel[0]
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

    @Test func aCoveredPlaceIsBlackAndTheRestStays() throws {
        let picture = try #require(CapturedPicture(paper(["sunflower2027"]), takenAt: Date()))
        let jpeg = try picture.jpeg(covering: [PictureArea(x: 60, y: 60, width: 600, height: 120)])
        #expect(try shade(jpeg, x: 300, y: 120) < 20)
        #expect(try shade(jpeg, x: 70, y: 70) < 20)
        #expect(try shade(jpeg, x: 300, y: 300) > 235)
        #expect(try shade(jpeg, x: 900, y: 120) > 235)
        #expect(jpeg.starts(with: [0xFF, 0xD8]))
        #expect(jpeg.count <= CapturedPicture.heaviestBytes)
    }

    @Test func aBigPictureIsMadeSmallerAndSaysByHowMuch() throws {
        let picture = try #require(CapturedPicture(paper([], width: 3136, height: 2000), takenAt: Date()))
        #expect(picture.width == 1568)
        #expect(picture.height == 1000)
        #expect(picture.scale == 0.5)
    }

    @Test func aNewLineOnThePaperIsANewScene() throws {
        let before = try #require(CapturedPicture(paper(["第一步"]), takenAt: Date()))
        let same = try #require(CapturedPicture(paper(["第一步"]), takenAt: Date()))
        let after = try #require(CapturedPicture(paper(["第一步", "第二步"]), takenAt: Date()))
        #expect(!same.glimpse.looksDifferent(from: before.glimpse))
        #expect(after.glimpse.looksDifferent(from: before.glimpse))
    }
}
#endif
