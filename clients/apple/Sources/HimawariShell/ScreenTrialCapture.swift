#if os(iOS) && canImport(ScreenCaptureKit)
import CoreImage
import CoreMedia
import Foundation
import HimawariCore
import ImageIO
@preconcurrency import ScreenCaptureKit

struct ScreenTrialPicture: Sendable {
    let jpeg: Data
    let width: Int
    let height: Int
    let takenAt: TimeInterval
}

private struct ScreenTrialFrame: @unchecked Sendable {
    let buffer: CVPixelBuffer
    let takenAt: TimeInterval
}

enum ScreenTrialEvent: Sendable {
    case started
    case notChosen
    case couldNotStart(String)
    case stopped(byOwner: Bool, detail: String)
}

@available(iOS 27.0, *)
final class ScreenTrialCapture: NSObject, @unchecked Sendable {
    private static let longestSide: CGFloat = 1560
    private static let quality: CGFloat = 0.6
    private static let believableDelay: TimeInterval = 5

    let events: AsyncStream<ScreenTrialEvent>
    private let report: AsyncStream<ScreenTrialEvent>.Continuation
    private let lock = NSLock()
    private let frames = DispatchQueue(label: "himawari.screen-trial.frames")
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var latest: ScreenTrialFrame?
    private var timeless = 0
    private var lastArrival: TimeInterval?
    private var worstDelay: TimeInterval = 0
    private var worstGap: TimeInterval = 0
    private var stream: SCStream?
    private var chosen = false

    override init() {
        (events, report) = AsyncStream.makeStream(of: ScreenTrialEvent.self)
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
            let running = stream
            stream = nil
            latest = nil
            return running
        }
        try? await running?.stopCapture()
        await MainActor.run {
            SCContentSharingPicker.shared.remove(self)
            SCContentSharingPicker.shared.isActive = false
        }
    }

    static var now: TimeInterval { CMClockGetTime(CMClockGetHostTimeClock()).seconds }

    var newestTime: TimeInterval? { lock.withLock { latest?.takenAt } }

    var framesWithoutTime: Int { lock.withLock { timeless } }

    var longestDelay: TimeInterval { lock.withLock { worstDelay } }

    var longestGap: TimeInterval { lock.withLock { worstGap } }

    func picture(after moment: TimeInterval) -> ScreenTrialPicture? {
        guard let frame = lock.withLock({ latest }), frame.takenAt > moment else { return nil }
        let image = CIImage(cvPixelBuffer: frame.buffer)
        let scale = min(1, Self.longestSide / max(image.extent.width, image.extent.height))
        let small = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        guard
            let colors = CGColorSpace(name: CGColorSpace.sRGB),
            let jpeg = context.jpegRepresentation(of: small, colorSpace: colors, options: [quality: Self.quality])
        else { return nil }
        return ScreenTrialPicture(jpeg: jpeg, width: Int(small.extent.width), height: Int(small.extent.height), takenAt: frame.takenAt)
    }

    private func start(_ filter: SCContentFilter) async {
        let first = lock.withLock {
            defer { chosen = true }
            return !chosen
        }
        guard first else { return }
        let starting = SCStream(filter: filter, configuration: SCStreamConfiguration(), delegate: self)
        do {
            try starting.addStreamOutput(self, type: .screen, sampleHandlerQueue: frames)
            try await starting.startCapture()
            lock.withLock { stream = starting }
            report.yield(.started)
        } catch {
            report.yield(.couldNotStart(Self.describe(error)))
        }
    }

    private static func describe(_ error: any Error) -> String {
        let failure = error as NSError
        return "\(failure.domain) \(failure.code) \(failure.localizedDescription)"
    }
}

@available(iOS 27.0, *)
extension ScreenTrialCapture: SCContentSharingPickerObserver {
    func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { await start(filter) }
    }

    func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        report.yield(.notChosen)
    }

    func contentSharingPickerStartDidFailWithError(_ error: any Error) {
        report.yield(.couldNotStart(Self.describe(error)))
    }
}

@available(iOS 27.0, *)
extension ScreenTrialCapture: SCStreamOutput, SCStreamDelegate {
    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let buffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let now = Self.now
        let stamped = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let trusted = stamped.isFinite && abs(now - stamped) < Self.believableDelay
        lock.withLock {
            latest = ScreenTrialFrame(buffer: buffer, takenAt: trusted ? stamped : now)
            if trusted { worstDelay = max(worstDelay, now - stamped) } else { timeless += 1 }
            if let lastArrival { worstGap = max(worstGap, now - lastArrival) }
            lastArrival = now
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        let byOwner = (error as? SCStreamError)?.code == .userStopped
        lock.withLock {
            self.stream = nil
            latest = nil
        }
        report.yield(.stopped(byOwner: byOwner, detail: Self.describe(error)))
    }
}
#endif
