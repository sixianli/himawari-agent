#if os(iOS) && DEBUG
import CoreGraphics
import CoreVideo
import Foundation
import HimawariCore
import ImageIO

final class StagedFilm: @unchecked Sendable {
    private static let eachFrame = Duration.milliseconds(200)

    private let lock = NSLock()
    private var showing: Task<Void, Never>?

    func play(_ folder: URL, to see: @escaping @Sendable (CVPixelBuffer) -> Void) {
        let task = Task.detached {
            while !Task.isCancelled {
                for file in StagedSenses.frames(in: folder) where !Task.isCancelled {
                    if let frame = Self.frame(file) { see(frame) }
                    try? await Task.sleep(for: Self.eachFrame)
                }
                try? await Task.sleep(for: Self.eachFrame)
            }
        }
        lock.withLock { showing = task }
    }

    func stop() {
        lock.withLock {
            showing?.cancel()
            showing = nil
        }
    }

    private static func frame(_ file: URL) -> CVPixelBuffer? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { return nil }
        var made: CVPixelBuffer?
        CVPixelBufferCreate(nil, image.width, image.height, kCVPixelFormatType_32BGRA, nil, &made)
        guard let made else { return nil }
        CVPixelBufferLockBaseAddress(made, [])
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        guard let canvas = CGContext(
            data: CVPixelBufferGetBaseAddress(made),
            width: image.width,
            height: image.height,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(made),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        ) else { return nil }
        canvas.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return made
    }
}
#endif
