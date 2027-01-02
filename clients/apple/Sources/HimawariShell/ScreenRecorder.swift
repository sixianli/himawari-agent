#if os(iOS) && canImport(ScreenCaptureKit)
import CoreMedia
import Foundation
import HimawariCore
@preconcurrency import ScreenCaptureKit

@available(iOS 27.0, *)
final class ScreenRecorder: NSObject, ScreenNews, SharedScreen, @unchecked Sendable {
    private static let betweenScreens: TimeInterval = 0.1
    private static let believableDelay: TimeInterval = 5
    private static let kept = 4

    private let queue = DispatchQueue(label: "himawari.screen", qos: .userInitiated)
    private let lock = NSLock()
    private var telling: (news: AsyncStream<ScreenRecording>, tell: AsyncStream<ScreenRecording>.Continuation)
    private var stream: SCStream?
    private var chosen = false
    private var resting = false
    private var asleep = false
    private var ended: (@Sendable (String) -> Void)?
    private var broke: String?
    private var waiting: (pixels: CVPixelBuffer, takenAt: TimeInterval)?
    private var shownAt: TimeInterval = 0

    override init() {
        telling = Self.line()
        super.init()
    }

    var news: AsyncStream<ScreenRecording> { lock.withLock { telling.news } }

    var isShowing: Bool { lock.withLock { stream != nil && !resting && !asleep } }

    var fault: String? { lock.withLock { broke } }

    private var tell: AsyncStream<ScreenRecording>.Continuation { lock.withLock { telling.tell } }

    private static func line() -> (news: AsyncStream<ScreenRecording>, tell: AsyncStream<ScreenRecording>.Continuation) {
        let (news, tell) = AsyncStream.makeStream(of: ScreenRecording.self, bufferingPolicy: .bufferingNewest(kept))
        return (news, tell)
    }

    func rest(ended: @escaping @Sendable (String) -> Void) -> Bool {
        let (running, tell) = lock.withLock {
            resting = true
            self.ended = ended
            return (stream, telling.tell)
        }
        tell.finish()
        guard let running else { return false }
        try? running.removeStreamOutput(self, type: .screen)
        queue.sync { waiting = nil }
        return true
    }

    func watchAgain() -> Bool {
        let running = lock.withLock {
            telling.tell.finish()
            telling = Self.line()
            ended = nil
            resting = false
            asleep = false
            return stream
        }
        guard let running else { return false }
        try? running.removeStreamOutput(self, type: .screen)
        do {
            try running.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            return true
        } catch {
            return false
        }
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
            ended = nil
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
        guard type == .screen, !lock.withLock({ resting }) else { return }
        let now = HostTime().now
        let stamped = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        let takenAt = stamped.isFinite && abs(now - stamped) < Self.believableDelay ? stamped : now
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else {
            let dark = [.blank, .suspended, .stopped].contains(Self.status(of: sampleBuffer))
            lock.withLock { asleep = dark }
            if !dark, waiting == nil { tell.yield(.unchanged(takenAt)) }
            return
        }
        lock.withLock { asleep = false }
        let scheduled = waiting != nil
        waiting = (pixels, takenAt)
        guard !scheduled else { return }
        queue.asyncAfter(deadline: .now() + max(0, shownAt + Self.betweenScreens - now)) { [weak self] in self?.show() }
    }

    private static func status(of sampleBuffer: CMSampleBuffer) -> SCFrameStatus? {
        let attached = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
        return (attached?.first?[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:))
    }

    func stream(_ stream: SCStream, didStopWithError error: any Error) {
        let fault = error as NSError
        let why = "\(fault.domain) \(fault.code)"
        let ended = lock.withLock {
            self.stream = nil
            broke = why
            return self.ended
        }
        ended?(why)
        tell.yield(.stopped(byOwner: (error as? SCStreamError)?.code == .userStopped))
    }
}
#endif
