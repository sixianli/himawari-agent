import CoreGraphics
import Foundation
import ImageIO

enum LookImages {
    private final class Kept {
        let image: CGImage

        init(_ image: CGImage) {
            self.image = image
        }
    }

    nonisolated(unsafe) private static let cache = NSCache<NSString, Kept>()

    static func read(_ file: URL, side: Int) -> CGImage? {
        let key = "\(side) \(file.path)" as NSString
        if let kept = cache.object(forKey: key) { return kept.image }
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        cache.setObject(Kept(image), forKey: key)
        return image
    }
}
