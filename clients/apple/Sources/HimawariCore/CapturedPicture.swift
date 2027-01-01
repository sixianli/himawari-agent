#if canImport(Vision) && canImport(CoreGraphics)
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

public enum CapturedPictureProblem: Error, Sendable, Equatable {
    case notDrawn
    case tooHeavy
}

public final class CapturedPicture: LivePicture, @unchecked Sendable {
    public static let longestSide = 1568
    static let heaviestBytes = 900_000
    private static let qualities = [0.75, 0.55, 0.35]
    private static let lane = PictureLane("captured-picture")
    private static let languages = ["zh-Hans", "zh-Hant", "ja-JP", "en-US"]

    public let takenAt: Date
    public let scale: Double
    public let up: PictureSide
    public let glimpse: PictureGlimpse
    private let image: CGImage

    public var width: Int { image.width }
    public var height: Int { image.height }

    public init?(_ original: CGImage, takenAt: Date, up: PictureSide = .up, longestSide: Int = CapturedPicture.longestSide) {
        let scale = min(1, Double(longestSide) / Double(max(original.width, original.height)))
        let width = max(1, Int((Double(original.width) * scale).rounded()))
        let height = max(1, Int((Double(original.height) * scale).rounded()))
        guard let context = Self.canvas(width: width, height: height) else { return nil }
        context.interpolationQuality = .high
        context.draw(original, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let image = context.makeImage(), let glimpse = Self.glimpse(of: image) else { return nil }
        self.image = image
        self.takenAt = takenAt
        self.scale = scale
        self.up = up
        self.glimpse = glimpse
    }

    public static func asSeen(_ frame: CGImage, aspect: Double, levelAt degrees: Double) -> CGImage? {
        guard let shown = frame.cropping(to: SeenFrame.shown(of: CGSize(width: frame.width, height: frame.height), aspect: aspect)) else { return nil }
        let quarters = SeenFrame.clockwiseQuarters(levelAt: degrees)
        guard quarters > 0 else { return shown }
        let sideways = quarters % 2 == 1
        let size = CGSize(width: sideways ? shown.height : shown.width, height: sideways ? shown.width : shown.height)
        guard let context = canvas(width: Int(size.width), height: Int(size.height)) else { return nil }
        context.translateBy(x: size.width / 2, y: size.height / 2)
        context.rotate(by: -CGFloat(quarters) * .pi / 2)
        context.draw(shown, in: CGRect(x: -shown.width / 2, y: -shown.height / 2, width: shown.width, height: shown.height))
        return context.makeImage()
    }

    public func readWords() async throws -> [PictureLine] {
        try await Self.lane.run { [self] in
            let words = VNRecognizeTextRequest()
            words.recognitionLevel = .accurate
            words.usesLanguageCorrection = false
            let known = try words.supportedRecognitionLanguages()
            words.recognitionLanguages = Self.languages.filter(known.contains)
            let codes = VNDetectBarcodesRequest()
            try Self.lane.look(with: VNImageRequestHandler(cgImage: image, options: [:]), for: [words, codes])
            let written = (words.results ?? []).compactMap { found in
                found.topCandidates(1).first.flatMap { line($0.string, in: found.boundingBox) }
            }
            let coded = (codes.results ?? []).compactMap { found in
                found.payloadStringValue.flatMap { line($0, in: found.boundingBox) }
            }
            return written + coded
        }
    }

    public func jpeg(covering areas: [PictureArea]) throws -> Data {
        guard let context = Self.canvas(width: width, height: height) else { throw CapturedPictureProblem.notDrawn }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        context.setFillColor(gray: 0, alpha: 1)
        for area in areas {
            context.fill(CGRect(x: area.x, y: height - area.y - area.height, width: area.width, height: area.height))
        }
        guard let covered = context.makeImage() else { throw CapturedPictureProblem.notDrawn }
        for quality in Self.qualities {
            let data = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
                throw CapturedPictureProblem.notDrawn
            }
            CGImageDestinationAddImage(destination, covered, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            guard CGImageDestinationFinalize(destination) else { throw CapturedPictureProblem.notDrawn }
            if data.length <= Self.heaviestBytes { return data as Data }
        }
        throw CapturedPictureProblem.tooHeavy
    }

    private func line(_ text: String, in box: CGRect) -> PictureLine? {
        let whole = CGRect(x: 0, y: 0, width: width, height: height)
        let area = CGRect(
            x: box.minX * whole.width,
            y: (1 - box.maxY) * whole.height,
            width: box.width * whole.width,
            height: box.height * whole.height
        ).integral.intersection(whole)
        guard !text.isEmpty, area.width >= 1, area.height >= 1 else { return nil }
        return PictureLine(text: text, x: Int(area.minX), y: Int(area.minY), width: Int(area.width), height: Int(area.height))
    }

    private static func canvas(width: Int, height: Int) -> CGContext? {
        CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )
    }

    private static func glimpse(of image: CGImage) -> PictureGlimpse? {
        let side = PictureGlimpse.side
        var shades = [UInt8](repeating: 0, count: side * side)
        let drawn = shades.withUnsafeMutableBytes { bytes in
            guard let context = CGContext(
                data: bytes.baseAddress,
                width: side,
                height: side,
                bitsPerComponent: 8,
                bytesPerRow: side,
                space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue
            ) else { return false }
            context.interpolationQuality = .high
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return true
        }
        return drawn ? PictureGlimpse(shades: shades) : nil
    }
}
#endif
