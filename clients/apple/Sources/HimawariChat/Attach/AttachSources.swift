#if os(iOS)
import CoreLocation
import Foundation
import HimawariCore
import SwiftUI
import UIKit

extension AttachReader {
    @concurrent
    static func image(_ image: UIImage, name: String) async -> ChatAttachment? {
        guard let data = image.jpegData(compressionQuality: jpegQuality) else { return nil }
        return ChatAttachment(name: name, content: .image(data: data, mimeType: "image/jpeg"))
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
