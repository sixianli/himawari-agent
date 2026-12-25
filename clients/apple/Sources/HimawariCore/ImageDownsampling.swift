#if canImport(ImageIO)
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

public final class DecodedPicture: @unchecked Sendable {
    public let image: CGImage

    public init(_ image: CGImage) {
        self.image = image
    }
}

public enum ImageDownsampling {
    public static func jpeg(_ data: Data, maxPixels: Int = ChatAttachmentPlanner.maxImagePixels, quality: Double) -> Data? {
        guard let image = opened(data).flatMap({ decoded($0, maxPixels: maxPixels) }) else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return output as Data
    }

    public static func picture(_ data: Data, maxPixels: Int = ChatAttachmentPlanner.maxImagePixels) -> DecodedPicture? {
        opened(data).flatMap { decoded($0, maxPixels: maxPixels) }.map(DecodedPicture.init)
    }

    public static func picture(_ data: Data, coveringSide side: Int) -> DecodedPicture? {
        guard let source = opened(data),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int,
              min(width, height) > 0
        else { return nil }
        let longest = (Double(side) * Double(max(width, height)) / Double(min(width, height))).rounded(.up)
        return decoded(source, maxPixels: Int(min(longest, Double(ChatAttachmentPlanner.maxImagePixels)))).map(DecodedPicture.init)
    }

    private static func opened(_ data: Data) -> CGImageSource? {
        CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
    }

    private static func decoded(_ source: CGImageSource, maxPixels: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}
#endif
