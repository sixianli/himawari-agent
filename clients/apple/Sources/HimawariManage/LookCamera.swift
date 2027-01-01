#if os(iOS)
import AVFoundation
import HimawariCore
import SwiftUI
import UIKit

final class LookCamera: NSObject, @unchecked Sendable {
    enum Opening: Equatable, Sendable {
        case waiting
        case open
        case notAllowed
        case missing
    }

    let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    private let queue = DispatchQueue(label: "win.siyi.himawari.look-camera")
    private let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
    private let lock = NSLock()
    private var waiting: CheckedContinuation<Data?, Never>?
    private var rotation: AVCaptureDevice.RotationCoordinator?

    func open() async -> Opening {
        guard let device else { return .missing }
        guard await AVCaptureDevice.requestAccess(for: .video) else { return .notAllowed }
        return await withCheckedContinuation { done in
            queue.async { [self] in done.resume(returning: start(device) ? .open : .missing) }
        }
    }

    func shoot() async -> Data? {
        await withCheckedContinuation { taken in
            queue.async { [self] in
                guard session.isRunning, lock.withLock({ waiting == nil }) else { return taken.resume(returning: nil) }
                lock.withLock { waiting = taken }
                if let connection = output.connection(with: .video), let angle = rotation?.videoRotationAngleForHorizonLevelCapture,
                   connection.isVideoRotationAngleSupported(angle) {
                    connection.videoRotationAngle = angle
                }
                output.capturePhoto(with: AVCapturePhotoSettings(), delegate: self)
            }
        }
    }

    func close() {
        queue.async { [self] in session.stopRunning() }
    }

    private func start(_ device: AVCaptureDevice) -> Bool {
        if session.inputs.isEmpty {
            guard let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input), session.canAddOutput(output) else { return false }
            session.beginConfiguration()
            session.sessionPreset = .photo
            session.addInput(input)
            session.addOutput(output)
            session.commitConfiguration()
            rotation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
        }
        session.startRunning()
        return session.isRunning
    }
}

extension LookCamera: AVCapturePhotoCaptureDelegate {
    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
        let data = error == nil ? photo.fileDataRepresentation() : nil
        let taken = lock.withLock {
            defer { waiting = nil }
            return waiting
        }
        taken?.resume(returning: data)
    }
}

struct LookLens: UIViewRepresentable {
    let camera: LookCamera

    func makeUIView(context: Context) -> LookLensView {
        LookLensView(camera.session)
    }

    func updateUIView(_ view: LookLensView, context: Context) {}
}

final class LookLensView: UIView {
    init(_ session: AVCaptureSession) {
        super.init(frame: .zero)
        guard let lens = layer as? AVCaptureVideoPreviewLayer else { return }
        lens.session = session
        lens.videoGravity = .resizeAspectFill
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override static var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
}
#endif
