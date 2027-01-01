#if os(iOS)
import AVFoundation
import HimawariCore
import SwiftUI
import UIKit
import VideoToolbox

final class SightCamera: NSObject, CallCamera, @unchecked Sendable {
    private struct Shown {
        var aspect = 0.0
        var level = SeenFrame.portraitDegrees
        var due = Date.distantPast
    }

    private static let secondsBetweenPictures: TimeInterval = 0.5
    private static let lenses: [AVCaptureDevice.DeviceType] = [.builtInTripleCamera, .builtInDualWideCamera, .builtInDualCamera, .builtInWideAngleCamera]

    let source = SightSource.camera
    let pictures: AsyncStream<LivePicture>
    let session = AVCaptureSession()
    private let lens: AsyncStream<LivePicture>.Continuation
    private let device: AVCaptureDevice?
    private let queue = DispatchQueue(label: "win.siyi.himawari.sight")
    private let lock = NSLock()
    private var shown = Shown()
    private var rotation: AVCaptureDevice.RotationCoordinator?
    private var level: NSKeyValueObservation?
    private var watching: [NSObjectProtocol] = []
    #if DEBUG
    private let stage = StagedSenses.launched()
    private let film = StagedFilm()
    #endif

    override init() {
        (pictures, lens) = AsyncStream.makeStream(of: LivePicture.self, bufferingPolicy: .bufferingNewest(1))
        device = AVCaptureDevice.DiscoverySession(deviceTypes: Self.lenses, mediaType: .video, position: .back).devices.first
        super.init()
    }

    var hasLight: Bool { device?.hasTorch ?? false }

    func mayLook() async -> Bool {
        #if DEBUG
        if stage != nil { return true }
        #endif
        return await AVCaptureDevice.requestAccess(for: .video)
    }

    func open() async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            queue.async { [self] in done.resume(with: Result { try start() }) }
        }
    }

    func light(_ on: Bool) {
        queue.async { [self] in
            guard let device, device.hasTorch, (try? device.lockForConfiguration()) != nil else { return }
            device.torchMode = on ? .on : .off
            device.unlockForConfiguration()
        }
    }

    func close() {
        lens.finish()
        #if DEBUG
        film.stop()
        #endif
        queue.async { [self] in
            watching.forEach { NotificationCenter.default.removeObserver($0) }
            watching = []
            level = nil
            rotation = nil
            session.stopRunning()
        }
    }

    func isShown(at aspect: Double) {
        lock.withLock { shown.aspect = aspect }
    }

    private func start() throws {
        #if DEBUG
        if let stage {
            film.play(stage.camera) { [weak self] in self?.see($0) }
            return
        }
        #endif
        guard let device else { throw AVError(.deviceNotConnected) }
        let input = try AVCaptureDeviceInput(device: device)
        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA]
        output.setSampleBufferDelegate(self, queue: queue)
        session.beginConfiguration()
        session.automaticallyConfiguresApplicationAudioSession = false
        session.sessionPreset = .hd1920x1080
        let fits = session.canAddInput(input) && session.canAddOutput(output)
        if fits {
            session.addInput(input)
            session.addOutput(output)
            if let connection = output.connection(with: .video), connection.isVideoRotationAngleSupported(SeenFrame.portraitDegrees) {
                connection.videoRotationAngle = SeenFrame.portraitDegrees
            }
        }
        session.commitConfiguration()
        guard fits else { throw AVError(.sessionConfigurationChanged) }
        startAtTheMainLens(device)
        watch(device)
        session.startRunning()
        guard session.isRunning else { throw AVError(.sessionNotRunning) }
    }

    private func startAtTheMainLens(_ device: AVCaptureDevice) {
        guard device.constituentDevices.first?.deviceType == .builtInUltraWideCamera,
              let main = device.virtualDeviceSwitchOverVideoZoomFactors.first,
              (try? device.lockForConfiguration()) != nil
        else { return }
        device.videoZoomFactor = CGFloat(truncating: main)
        device.unlockForConfiguration()
    }

    private func watch(_ device: AVCaptureDevice) {
        let rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
        self.rotation = rotation
        level = rotation.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.initial, .new]) { [weak self] _, change in
            guard let self, let degrees = change.newValue else { return }
            lock.withLock { shown.level = Double(degrees) }
        }
        let ends: [Notification.Name] = [AVCaptureSession.wasInterruptedNotification, AVCaptureSession.runtimeErrorNotification]
        watching = ends.map { name in
            NotificationCenter.default.addObserver(forName: name, object: session, queue: nil) { [lens] _ in lens.finish() }
        } + [NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [lens] _ in lens.finish() }]
    }

    private func see(_ frame: CVPixelBuffer) {
        let now = Date()
        guard let shown = due(now) else { return }
        var drawn: CGImage?
        VTCreateCGImageFromCVPixelBuffer(frame, options: nil, imageOut: &drawn)
        guard let drawn,
              let seen = CapturedPicture.asSeen(drawn, aspect: shown.aspect, levelAt: shown.level),
              let picture = CapturedPicture(seen, takenAt: now)
        else { return }
        lens.yield(picture)
    }

    private func due(_ now: Date) -> Shown? {
        lock.withLock {
            guard shown.aspect > 0, now >= shown.due else { return nil }
            shown.due = now.addingTimeInterval(Self.secondsBetweenPictures)
            return shown
        }
    }
}

extension SightCamera: AVCaptureVideoDataOutputSampleBufferDelegate {
    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        if let frame = CMSampleBufferGetImageBuffer(sampleBuffer) { see(frame) }
    }
}

struct SightPicture: View {
    let camera: CallCamera

    var body: some View {
        if let camera = camera as? SightCamera { LensPicture(camera: camera) }
    }
}

private struct LensPicture: UIViewRepresentable {
    let camera: SightCamera

    func makeUIView(context: Context) -> LensView {
        UIApplication.shared.isIdleTimerDisabled = true
        return LensView(camera: camera)
    }

    func updateUIView(_ view: LensView, context: Context) {}

    static func dismantleUIView(_ view: LensView, coordinator: ()) {
        UIApplication.shared.isIdleTimerDisabled = false
    }
}

private final class LensView: UIView {
    private let camera: SightCamera

    init(camera: SightCamera) {
        self.camera = camera
        super.init(frame: .zero)
        backgroundColor = .black
        lens.session = camera.session
        lens.videoGravity = .resizeAspectFill
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }

    private var lens: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width > 0, bounds.height > 0 else { return }
        camera.isShown(at: bounds.width / bounds.height)
    }
}
#endif
