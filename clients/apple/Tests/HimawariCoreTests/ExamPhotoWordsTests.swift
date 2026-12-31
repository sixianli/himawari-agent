#if canImport(Vision) && canImport(CoreGraphics)
import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import HimawariCore

private let output = ProcessInfo.processInfo.environment["EXAM_WORDS_OUT"]

@Suite struct ExamPhotoWordsTests {
    private struct Read: Encodable {
        let width: Int
        let height: Int
        let lines: [PictureLine]
    }

    @Test(.enabled(if: output != nil)) func writesWhatThePhoneReadsInEveryExamPhoto() async throws {
        let photos = URL(fileURLWithPath: #filePath).appending(path: "../../../../../test/fixtures/live-view-eval/photos").standardizedFileURL
        let files = try FileManager.default.contentsOfDirectory(at: photos, includingPropertiesForKeys: nil).filter { $0.pathExtension == "jpg" }
        #expect(!files.isEmpty)
        var words: [String: Read] = [:]
        for file in files {
            let source = try #require(CGImageSourceCreateWithURL(file as CFURL, nil))
            let photo = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
            let picture = try #require(CapturedPicture(photo, takenAt: Date()))
            words[file.lastPathComponent] = Read(width: picture.width, height: picture.height, lines: try await DeviceAPI.plain(picture.readWords()))
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        try encoder.encode(words).write(to: URL(fileURLWithPath: try #require(output)))
    }
}
#endif
