#if os(iOS)
import CoreImage
import CoreMedia
import Foundation
import HimawariCore

struct RecordedScreen: ScreenFrame, @unchecked Sendable {
    let takenAt: TimeInterval
    let shades: ScreenShades
    private let pixels: CVPixelBuffer
    private static let context = CIContext(options: [.cacheIntermediates: false])

    init?(_ shown: CVPixelBuffer, takenAt: TimeInterval) {
        guard let pixels = Self.copy(shown), let shades = Self.shades(of: pixels) else { return nil }
        self.takenAt = takenAt
        self.pixels = pixels
        self.shades = shades
    }

    func picture() -> CapturedPicture? {
        let whole = CIImage(cvPixelBuffer: pixels)
        let scale = min(1, CGFloat(CapturedPicture.longestSide) / max(whole.extent.width, whole.extent.height))
        let small = whole.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        guard let image = Self.context.createCGImage(small, from: small.extent) else { return nil }
        return CapturedPicture(image, takenAt: Date(timeIntervalSinceNow: takenAt - HostTime().now))
    }

    private static func copy(_ shown: CVPixelBuffer) -> CVPixelBuffer? {
        var made: CVPixelBuffer?
        CVPixelBufferCreate(nil, CVPixelBufferGetWidth(shown), CVPixelBufferGetHeight(shown), CVPixelBufferGetPixelFormatType(shown), nil, &made)
        guard let made else { return nil }
        CVPixelBufferLockBaseAddress(shown, .readOnly)
        CVPixelBufferLockBaseAddress(made, [])
        defer {
            CVPixelBufferUnlockBaseAddress(made, [])
            CVPixelBufferUnlockBaseAddress(shown, .readOnly)
        }
        if CVPixelBufferIsPlanar(shown) {
            for plane in 0 ..< CVPixelBufferGetPlaneCount(shown) {
                guard let from = CVPixelBufferGetBaseAddressOfPlane(shown, plane), let to = CVPixelBufferGetBaseAddressOfPlane(made, plane) else { return nil }
                copyRows(
                    from: from, every: CVPixelBufferGetBytesPerRowOfPlane(shown, plane),
                    to: to, every: CVPixelBufferGetBytesPerRowOfPlane(made, plane),
                    rows: CVPixelBufferGetHeightOfPlane(shown, plane)
                )
            }
        } else {
            guard let from = CVPixelBufferGetBaseAddress(shown), let to = CVPixelBufferGetBaseAddress(made) else { return nil }
            copyRows(
                from: from, every: CVPixelBufferGetBytesPerRow(shown),
                to: to, every: CVPixelBufferGetBytesPerRow(made),
                rows: CVPixelBufferGetHeight(shown)
            )
        }
        CVBufferPropagateAttachments(shown, made)
        return made
    }

    private static func copyRows(from: UnsafeMutableRawPointer, every stride: Int, to: UnsafeMutableRawPointer, every newStride: Int, rows: Int) {
        for row in 0 ..< rows { memcpy(to + row * newStride, from + row * stride, min(stride, newStride)) }
    }

    private static func shades(of pixels: CVPixelBuffer) -> ScreenShades? {
        CVPixelBufferLockBaseAddress(pixels, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(pixels, .readOnly) }
        let planar = CVPixelBufferIsPlanar(pixels)
        let base = planar ? CVPixelBufferGetBaseAddressOfPlane(pixels, 0) : CVPixelBufferGetBaseAddress(pixels)
        guard let base else { return nil }
        let height = CVPixelBufferGetHeight(pixels)
        let stride = planar ? CVPixelBufferGetBytesPerRowOfPlane(pixels, 0) : CVPixelBufferGetBytesPerRow(pixels)
        let green = planar ? 0 : 1
        let luma = UnsafeBufferPointer(start: base.assumingMemoryBound(to: UInt8.self) + green, count: height * stride - green)
        return ScreenShades(luma: luma, width: CVPixelBufferGetWidth(pixels), height: height, bytesPerRow: stride, pixelStride: planar ? 1 : 4)
    }
}

struct HostTime: PhoneTime {
    var now: TimeInterval { CMClockGetTime(CMClockGetHostTimeClock()).seconds }
    func pause(_ seconds: TimeInterval) async { try? await Task.sleep(for: .seconds(seconds)) }
}

enum ScreenRecording: Sendable {
    case began
    case screen(RecordedScreen)
    case unchanged(TimeInterval)
    case notShared
    case stopped(byOwner: Bool)
}

protocol ScreenNews: AnyObject, Sendable {
    var news: AsyncStream<ScreenRecording> { get }
    @MainActor func choose()
    func stop() async
}
#endif
