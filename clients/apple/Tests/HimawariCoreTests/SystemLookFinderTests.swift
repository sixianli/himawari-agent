#if canImport(Vision) && canImport(CoreGraphics)
import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import HimawariCore

struct SystemLookFinderTests {
    private func file(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "jpg", subdirectory: "Fixtures/looks"))
        return try Data(contentsOf: url)
    }

    private func pixels(_ png: Data) throws -> (side: Int, alpha: [UInt8]) {
        let source = try #require(CGImageSourceCreateWithData(png as CFData, nil))
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(image.width == image.height)
        var alpha = [UInt8](repeating: 0, count: image.width * image.height)
        let drawn = alpha.withUnsafeMutableBytes { bytes in
            CGContext(data: bytes.baseAddress, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue)?
                .draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height)) != nil
        }
        #expect(drawn)
        return (image.width, alpha)
    }

    @Test func onlyTheMugLeavesTheDeskAndItsPlaceIsKnown() async throws {
        let finder = SystemLookFinder()
        let photo = try await finder.photo(file("mug"), asSeen: true)
        #expect(photo.width == 820 && photo.height == 820)
        let mug = try #require(LookThing.aimed(in: try await finder.things(in: photo)))
        let cut = try await finder.cut(mug, from: photo)
        #expect(cut.png.count <= 2 * 1024 * 1024)
        #expect(abs(cut.square.left + cut.square.side / 2 - 0.57) < 0.08 && abs(cut.square.top + cut.square.side / 2 - 0.59) < 0.08, "\(cut.square) is not around the mug")
        #expect((0.4...0.65).contains(cut.square.side), "\(cut.square) is not the size of the mug")
        let (side, alpha) = try pixels(cut.png)
        #expect(alpha[0] == 0 && alpha[side - 1] == 0, "the desk around the mug is sent too")
        #expect(alpha[side / 2 * side + side / 2] == 255, "the mug itself is missing")
    }

    @Test func aPhotoWithAFaceStopsBeforeAnythingIsCut() async throws {
        let finder = SystemLookFinder()
        let photo = try await finder.photo(file("face"), asSeen: false)
        await #expect(throws: LookProblem.face) { try await finder.things(in: photo) }
    }

    @Test func aDrawingOfADinosaurIsNotAFace() async throws {
        let finder = SystemLookFinder()
        let photo = try await finder.photo(file("drawing"), asSeen: false)
        #expect(try await !finder.things(in: photo).isEmpty)
    }

    @Test func aFileThatIsNoPictureSaysSo() async {
        await #expect(throws: LookProblem.unreadable) { try await SystemLookFinder().photo(Data("words".utf8), asSeen: false) }
    }
}
#endif
