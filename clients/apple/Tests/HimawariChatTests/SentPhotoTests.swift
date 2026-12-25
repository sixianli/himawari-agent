import CoreGraphics
import Foundation
import HimawariCore
import Testing
@testable import HimawariChat

@MainActor
struct SentPhotoTests {
    @MainActor
    private final class Downloads {
        var answers: [Data?]
        var asked = 0

        init(_ answers: [Data?]) {
            self.answers = answers
        }

        func next() -> Data? {
            asked += 1
            return answers.isEmpty ? nil : answers.removeFirst()
        }
    }

    private func onePixel() throws -> DecodedPicture {
        let context = try #require(CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        return DecodedPicture(try #require(context.makeImage()))
    }

    private func isShown(_ photo: SentPhoto) -> Bool {
        if case .shown = photo.phase { true } else { false }
    }

    private func isFailed(_ photo: SentPhoto) -> Bool {
        if case .failed = photo.phase { true } else { false }
    }

    @Test func aPhotoThatFailedToDownloadShowsAfterTryingAgain() async throws {
        let picture = try onePixel()
        let downloads = Downloads([nil, Data([1])])
        let photo = SentPhoto()
        await photo.load("r", from: { _ in downloads.next() }) { _ in picture }
        #expect(isFailed(photo))
        await photo.load("r", from: { _ in downloads.next() }) { _ in picture }
        #expect(isShown(photo))
    }

    @Test func aPhotoAlreadyShownIsNotDownloadedAgain() async throws {
        let picture = try onePixel()
        let downloads = Downloads([Data([1]), nil])
        let photo = SentPhoto()
        await photo.load("r", from: { _ in downloads.next() }) { _ in picture }
        await photo.load("r", from: { _ in downloads.next() }) { _ in picture }
        #expect(isShown(photo))
        #expect(downloads.asked == 1)
    }

    @Test func bytesThatAreNotAPictureCountAsFailed() async {
        let photo = SentPhoto()
        await photo.load("r", from: { _ in Data([1]) }) { _ in nil }
        #expect(isFailed(photo))
    }

    @Test func aReleasedPhotoLoadsAgainWhenItComesBack() async throws {
        let picture = try onePixel()
        let photo = SentPhoto(picture)
        photo.release()
        #expect(!isShown(photo))
        await photo.load("r", from: { _ in Data([1]) }) { _ in picture }
        #expect(isShown(photo))
    }
}
