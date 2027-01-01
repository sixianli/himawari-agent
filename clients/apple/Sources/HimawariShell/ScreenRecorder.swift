#if os(iOS) && canImport(ScreenCaptureKit)
import CoreMedia
import Foundation
@preconcurrency import ScreenCaptureKit

@available(iOS 27.0, *)
final class ScreenRecorder: NSObject, ScreenNews, @unchecked Sendable {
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
