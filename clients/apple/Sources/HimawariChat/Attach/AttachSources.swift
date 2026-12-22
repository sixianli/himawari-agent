#if os(iOS)
import CoreLocation
import Foundation
import HimawariCore
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum AttachFailure: Error, Equatable {
    case unreadable
    case noLocation
    case problem(ChatAttachmentProblem)
    case imagesUnsupported
}

public enum AttachReader {
    static let jpegQuality: CGFloat = 0.85

    @concurrent
    static func image(_ image: UIImage, name: String) async -> ChatAttachment? {
        guard let data = image.jpegData(compressionQuality: jpegQuality) else { return nil }
        return ChatAttachment(name: name, content: .image(data: data, mimeType: "image/jpeg"))
    }

    @concurrent
    public static func image(data: Data, name: String, id: String = OutgoingMessage.newId()) async -> ChatAttachment? {
        guard let jpeg = ImageDownsampling.jpeg(data, quality: jpegQuality) else { return nil }
        let original = try? ChatFileShelf.applicationSupport().keep(data, named: originalName(data, base: name), id: id)
        return ChatAttachment(id: id, name: name, content: .image(data: jpeg, mimeType: "image/jpeg", original: original), originalBytes: data.count)
    }

    static func originalName(_ data: Data, base: String) -> String {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let identifier = CGImageSourceGetType(source) as String?,
              let ext = UTType(identifier)?.preferredFilenameExtension
        else { return base }
        return "\(base).\(ext)"
    }

    @concurrent
    static func file(at url: URL, limits: AttachmentLimits) async throws -> ChatAttachment {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let name = url.lastPathComponent
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize
        if let problem = ChatAttachmentPlanner.fileProblem(bytes: size, limits: limits) {
            throw problem == .fileUnreadable ? AttachFailure.unreadable : AttachFailure.problem(problem)
        }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        if type.conforms(to: .image), limits.imageCharacters == 0 { throw AttachFailure.imagesUnsupported }
        if type.conforms(to: .image), let data = try? Data(contentsOf: url), let attachment = await image(data: data, name: name) {
            return attachment
        }
        let id = OutgoingMessage.newId()
        guard let kept = try? ChatFileShelf.applicationSupport().keep(copyOf: url, id: id) else { throw AttachFailure.unreadable }
        return ChatAttachment(id: id, name: name, content: .file(kept), originalBytes: kept.count)
    }
}

@MainActor
final class CurrentPlace: NSObject, @preconcurrency CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var authorizationWaiters: [CheckedContinuation<Void, Never>] = []
    private var locationWaiter: CheckedContinuation<CLLocation?, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
    }

    func attachment(name: String) async throws -> ChatAttachment {
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation { continuation in
                authorizationWaiters.append(continuation)
                manager.requestWhenInUseAuthorization()
            }
        }
        guard [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus) else { throw AttachFailure.noLocation }
        let location: CLLocation? = await withCheckedContinuation { continuation in
            locationWaiter?.resume(returning: nil)
            locationWaiter = continuation
            manager.requestLocation()
        }
        guard let location else { throw AttachFailure.noLocation }
        let address = try? await CLGeocoder().reverseGeocodeLocation(location).first.map(Self.address)
        let place = SharedPlace(latitude: location.coordinate.latitude, longitude: location.coordinate.longitude, accuracy: location.horizontalAccuracy, address: address ?? nil)
        return ChatAttachment(name: name, content: .place(place))
    }

    static func address(_ placemark: CLPlacemark) -> String? {
        let parts = [placemark.name, placemark.thoroughfare, placemark.locality, placemark.administrativeArea, placemark.country]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
        var seen = Set<String>()
        let unique = parts.filter { seen.insert($0).inserted }
        return unique.isEmpty ? nil : unique.joined(separator: ", ")
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        let waiting = authorizationWaiters
        authorizationWaiters.removeAll()
        waiting.forEach { $0.resume() }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        locationWaiter?.resume(returning: locations.last(where: { $0.horizontalAccuracy >= 0 }))
        locationWaiter = nil
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        locationWaiter?.resume(returning: nil)
        locationWaiter = nil
    }
}

struct CameraPicker: UIViewControllerRepresentable {
    let picked: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let controller = UIImagePickerController()
        controller.sourceType = UIImagePickerController.isSourceTypeAvailable(.camera) ? .camera : .photoLibrary
        controller.delegate = context.coordinator
        return controller
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(picked: picked) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let picked: (UIImage?) -> Void

        init(picked: @escaping (UIImage?) -> Void) {
            self.picked = picked
        }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            picked(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            picked(nil)
        }
    }
}
#endif
