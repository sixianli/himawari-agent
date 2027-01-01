#if canImport(Vision) && canImport(CoreGraphics) && !os(watchOS)
import CoreGraphics
import CoreVideo
import Dispatch
import Foundation
import ImageIO
import UniformTypeIdentifiers
import Vision

public actor SystemLookFinder: LookFinding {
    private struct Seen {
        let photo: UUID
        let image: CGImage
        let handler: VNImageRequestHandler
        let things: VNInstanceMaskObservation
    }

    private static let longestSide = 2048
    private static let smallestShare = 0.004
    private static let room = 1.06
    private static let sentSides = [1024, 832, 640, 448]
    private static let heaviestBytes = 2 * 1024 * 1024
    private static let solid: Float = 0.5

    private static let waitingPlace = DispatchSerialQueue(label: "win.siyi.himawari.look-finder", qos: .userInitiated)

    private var seen: Seen?

    public init() {}

    public nonisolated var unownedExecutor: UnownedSerialExecutor { Self.waitingPlace.asUnownedSerialExecutor() }

    public func photo(_ data: Data, asSeen: Bool) throws -> LookPhoto {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Self.longestSide,
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let whole = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let image = asSeen ? Self.middleSquare(of: whole) : whole,
              let kept = Self.encoded(image, as: .jpeg)
        else { throw LookProblem.unreadable }
        return LookPhoto(data: kept, width: image.width, height: image.height)
    }

    public func things(in photo: LookPhoto) throws -> [LookThing] {
        guard let source = CGImageSourceCreateWithData(photo.data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
        else { throw LookProblem.unreadable }
        guard try !Self.hasFace(image) else { throw LookProblem.face }
        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        let request = VNGenerateForegroundInstanceMaskRequest()
        try handler.perform([request])
        guard let found = request.results?.first else { throw LookProblem.nothingThere }
        seen = Seen(photo: photo.id, image: image, handler: handler, things: found)
        return Self.things(in: found, width: image.width, height: image.height)
    }

    public func cut(_ thing: LookThing, from photo: LookPhoto) throws -> LookCutOut {
        if seen?.photo != photo.id { _ = try things(in: photo) }
        guard let seen else { throw LookProblem.nothingThere }
        let mask = try seen.things.generateScaledMaskForImage(forInstances: IndexSet(integer: thing.id), from: seen.handler)
        guard let (alone, box) = Self.alone(seen.image, under: mask) else { throw LookProblem.nothingThere }
        let side = max(box.width, box.height) * Self.room
        let square = CGRect(x: box.midX - side / 2, y: box.midY - side / 2, width: side, height: side)
        for most in Self.sentSides {
            guard let drawn = Self.drawn(alone, square: square, side: min(most, Int(side.rounded(.up)))),
                  let png = Self.encoded(drawn, as: .png)
            else { throw LookProblem.unreadable }
            guard png.count <= Self.heaviestBytes else { continue }
            guard try !Self.hasFace(drawn) else { throw LookProblem.face }
            return LookCutOut(png: png, square: Self.frame(of: square, width: seen.image.width, height: seen.image.height))
        }
        throw LookProblem.unreadable
    }

    private static func hasFace(_ image: CGImage) throws -> Bool {
        let faces = VNDetectFaceRectanglesRequest()
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([faces])
        return !(faces.results ?? []).isEmpty
    }

    private static func middleSquare(of image: CGImage) -> CGImage? {
        let side = min(image.width, image.height)
        return image.cropping(to: CGRect(x: (image.width - side) / 2, y: (image.height - side) / 2, width: side, height: side))
    }

    private static func encoded(_ image: CGImage, as type: UTType) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    private static func frame(of square: CGRect, width: Int, height: Int) -> LookFrame {
        let longest = Double(max(width, height))
        return LookFrame(
            left: (square.minX + (longest - Double(width)) / 2) / longest,
            top: (square.minY + (longest - Double(height)) / 2) / longest,
            side: square.width / longest
        )
    }

    private static func things(in found: VNInstanceMaskObservation, width: Int, height: Int) -> [LookThing] {
        let labels = found.instanceMask
        CVPixelBufferLockBaseAddress(labels, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(labels, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(labels)?.assumingMemoryBound(to: UInt8.self) else { return [] }
        let across = CVPixelBufferGetWidth(labels)
        let down = CVPixelBufferGetHeight(labels)
        let row = CVPixelBufferGetBytesPerRow(labels)
        var boxes: [Int: (left: Int, top: Int, right: Int, bottom: Int, count: Int)] = [:]
        for y in 0..<down {
            for x in 0..<across {
                let label = Int(base[y * row + x])
                guard label > 0 else { continue }
                let box = boxes[label] ?? (x, y, x, y, 0)
                boxes[label] = (min(box.left, x), box.top, max(box.right, x), y, box.count + 1)
            }
        }
        let longest = Double(max(width, height))
        let wide = Double(width) / Double(across)
        let tall = Double(height) / Double(down)
        let aside = (longest - Double(width)) / 2
        let above = (longest - Double(height)) / 2
        return boxes.filter { Double($0.value.count) / Double(across * down) >= smallestShare && found.allInstances.contains($0.key) }
            .map { label, box in
                LookThing(
                    id: label,
                    left: (Double(box.left) * wide + aside) / longest,
                    top: (Double(box.top) * tall + above) / longest,
                    width: Double(box.right - box.left + 1) * wide / longest,
                    height: Double(box.bottom - box.top + 1) * tall / longest
                )
            }
            .sorted { $0.id < $1.id }
    }

    private static func canvas(_ width: Int, _ height: Int) -> CGContext? {
        CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
    }

    private static func alone(_ image: CGImage, under mask: CVPixelBuffer) -> (CGImage, CGRect)? {
        let width = image.width
        let height = image.height
        guard CVPixelBufferGetPixelFormatType(mask) == kCVPixelFormatType_OneComponent32Float,
              CVPixelBufferGetWidth(mask) == width, CVPixelBufferGetHeight(mask) == height,
              let context = canvas(width, height)
        else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        CVPixelBufferLockBaseAddress(mask, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(mask, .readOnly) }
        guard let pixels = context.data?.assumingMemoryBound(to: UInt8.self),
              let shares = CVPixelBufferGetBaseAddress(mask)
        else { return nil }
        let row = CVPixelBufferGetBytesPerRow(mask)
        var (left, top, right, bottom) = (width, height, -1, -1)
        for y in 0..<height {
            let line = shares.advanced(by: y * row).assumingMemoryBound(to: Float.self)
            for x in 0..<width {
                let share = min(max(line[x], 0), 1)
                let pixel = pixels + (y * width + x) * 4
                for channel in 0..<4 { pixel[channel] = UInt8((Float(pixel[channel]) * share).rounded()) }
                guard share >= solid else { continue }
                left = min(left, x)
                right = max(right, x)
                top = min(top, y)
                bottom = max(bottom, y)
            }
        }
        guard right >= left, bottom >= top, let alone = context.makeImage() else { return nil }
        return (alone, CGRect(x: left, y: top, width: right - left + 1, height: bottom - top + 1))
    }

    private static func drawn(_ alone: CGImage, square: CGRect, side: Int) -> CGImage? {
        guard side > 0, let context = canvas(side, side) else { return nil }
        let scale = Double(side) / square.width
        context.interpolationQuality = .high
        context.draw(alone, in: CGRect(
            x: -square.minX * scale,
            y: Double(side) - (Double(alone.height) - square.minY) * scale,
            width: Double(alone.width) * scale,
            height: Double(alone.height) * scale
        ))
        return context.makeImage()
    }
}
#endif
