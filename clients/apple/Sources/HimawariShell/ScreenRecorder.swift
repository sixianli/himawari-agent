#if os(iOS) && canImport(ScreenCaptureKit)
import CoreImage
import CoreMedia
import Foundation
import HimawariCore
@preconcurrency import ScreenCaptureKit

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
    case stopped
}

@available(iOS 27.0, *)
final class ScreenRecorder: NSObject, @unchecked Sendable {
    private static let betweenScreens: TimeInterval = 0.1
    private static let believableDelay: TimeInterval = 5
    private static let kept = 4

    let news: AsyncStream<ScreenRecording>
    private let tell: AsyncStream<ScreenRecording>.Continuation
    private let queue = DispatchQueue(label: "himawari.screen", qos: .userInitiated)
    private let lock = NSLock()
    private var stream: SCStream?
    private var chosen = false
    private var waiting: (pixels: CVPixelBuffer, takenAt: TimeInterval)?
    private var shownAt: TimeInterval = 0

    override init() {
        (news, tell) = AsyncStream.makeStream(of: ScreenRecording.self, bufferingPolicy: .bufferingNewest(Self.kept))
        super.init()
    }

    @MainActor func choose() {
        let picker = SCContentSharingPicker.shared
        var configuration = SCContentSharingPickerConfiguration()
        configuration.showsMicrophoneControl = false
        picker.defaultConfiguration = configuration
        picker.add(self)
        picker.isActive = true
        picker.present()
    }

    func stop() async {
        let running = lock.withLock {
            chosen = true
            defer { stream = nil }
            return stream
        }
        try? await running?.stopCapture()
        queue.sync { waiting = nil }
        tell.finish()
        await MainActor.run {
            SCContentSharingPicker.shared.remove(self)
            SCContentSharingPicker.shared.isActive = false
        }
    }

    private func start(_ filter: SCContentFilter) async {
        let first = lock.withLock {
            defer { chosen = true }
            return !chosen
        }
        guard first else { return }
        let starting = SCStream(filter: filter, configuration: SCStreamConfiguration(), delegate: self)
        do {
            try starting.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try await starting.startCapture()
            lock.withLock { stream = starting }
            tell.yield(.began)
        } catch {
            tell.yield(.notShared)
        }
    }

    private func show() {
        guard let (pixels, takenAt) = waiting else { return }
        waiting = nil
        shownAt = HostTime().now
        if let screen = RecordedScreen(pixels, takenAt: takenAt) { tell.yield(.screen(screen)) }
    }
}

@available(iOS 27.0, *)
extension ScreenRecorder: SCContentSharingPickerObserver {
    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { await start(filter) }
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        tell.yield(.notShared)
    }

    func contentSharingPickerStartDidFailWithError(_ error: any Error) {
        tell.yield(.notShared)
    }
}

@available(iOS 27.0, *)
extension ScreenRecorder: SCStreamOutput, SCStreamDelegate {
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen else { return }
        let now = HostTime().now
        let stamped = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let takenAt = stamped.isFinite && abs(now - stamped) < Self.believableDelay ? stamped : now
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            if waiting == nil { tell.yield(.unchanged(takenAt)) }
            return
        }
        let scheduled = waiting != nil
        waiting = (pixels, takenAt)
        guard !scheduled else { return }
        queue.asyncAfter(deadline: .now() + max(0, shownAt + Self.betweenScreens - now)) { [weak self] in self?.show() }
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        lock.withLock { self.stream = nil }
        tell.yield(.stopped)
    }
}
#endif
