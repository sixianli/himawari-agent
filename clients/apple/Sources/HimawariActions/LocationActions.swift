#if os(iOS) && canImport(CoreLocation)
import CoreLocation
import Foundation
import HimawariCore
import UIKit

public struct LocationPermission: DevicePermission {
    public var id: String { "location" }
    public var name: LocalizedLine { line("位置", "Location", "位置情報") }
    public var settingsPath: LocalizedLine { SettingsPath.app }
    public var shownToOwner: Bool { false }
    public var ask: LocalizedLine { line("想知道你现在在哪", "Wants to know where you are", "今いる場所を教えてください") }
    public var purpose: LocalizedLine {
        line("你问“我现在在哪”“附近有什么”时，Himawari 用这台 iPhone 现场定一次位。",
             "When you ask where you are or what's nearby, Himawari locates this iPhone once.",
             "「今どこ」「近くに何がある」と聞くと、この iPhone で一度だけ測位します。")
    }

    public func status() async -> DevicePermissionStatus {
        await MainActor.run { Self.map(CLLocationManager().authorizationStatus) }
    }

    public func request() async -> DevicePermissionStatus {
        await LocationAsk().answer()
        return await status()
    }

    static func map(_ status: CLAuthorizationStatus) -> DevicePermissionStatus {
        switch status {
        case .authorizedAlways, .authorizedWhenInUse: .authorized
        case .notDetermined: .notDetermined
        case .restricted: .unavailable
        default: .denied
        }
    }
}

@MainActor
private final class LocationAsk: NSObject, @preconcurrency CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var waiting: CheckedContinuation<Void, Never>?

    func answer() async {
        guard manager.authorizationStatus == .notDetermined else { return }
        await withCheckedContinuation { continuation in
            waiting = continuation
            manager.delegate = self
            manager.requestWhenInUseAuthorization()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        waiting?.resume()
        waiting = nil
    }
}

@MainActor
final class CurrentLocator: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let preciseKey = "CurrentLocation"

    private let manager = CLLocationManager()
    private let geocoder = CLGeocoder()
    private var updates: AsyncStream<LocationReading>.Continuation?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
    }

    var precise: Bool { manager.accuracyAuthorization == .fullAccuracy }

    func locate(_ patience: LocationPatience = .standard) async -> LocationReading? {
        if !precise, UIApplication.shared.applicationState == .active {
            _ = try? await manager.requestTemporaryFullAccuracyAuthorization(withPurposeKey: Self.preciseKey)
        }
        let (readings, updates) = AsyncStream.makeStream(of: LocationReading.self)
        self.updates = updates
        if let known = manager.location { updates.yield(Self.reading(known)) }
        manager.startUpdatingLocation()
        let best = await patience.best(from: readings, precise: precise)
        manager.stopUpdatingLocation()
        updates.finish()
        return best
    }

    func address(of reading: LocationReading) async -> String? {
        let limit = Task { [weak self] in
            try await Task.sleep(for: .seconds(LocationPatience.addressSeconds))
            self?.geocoder.cancelGeocode()
        }
        defer { limit.cancel() }
        return await withCheckedContinuation { continuation in
            geocoder.reverseGeocodeLocation(CLLocation(latitude: reading.latitude, longitude: reading.longitude)) { @Sendable placemarks, _ in
                continuation.resume(returning: placemarks?.first.flatMap(LocationActions.address))
            }
        }
    }

    static func reading(_ location: CLLocation) -> LocationReading {
        LocationReading(
            latitude: location.coordinate.latitude,
            longitude: location.coordinate.longitude,
            accuracyMeters: location.horizontalAccuracy,
            at: location.timestamp
        )
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        for location in locations { updates?.yield(Self.reading(location)) }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .denied { updates?.finish() }
    }
}

public final class LocationActions: DeviceActionHandler, @unchecked Sendable {
    public let names = ["location.current"]
    public let readOnly: Set<String> = ["location.current"]
    public let permission: DevicePermission = LocationPermission()

    public init() {}

    public func snapshot(_ delivery: DeviceActionDelivery) async throws -> JSONObject? { [:] }

    public func perform(_ delivery: DeviceActionDelivery) async throws -> JSONObject {
        guard let fix = await CurrentLocator.fix() else { throw DeviceActionFailure(.system("LOCATION_UNAVAILABLE")) }
        var result: JSONObject = [
            "latitude": .number(fix.reading.latitude),
            "longitude": .number(fix.reading.longitude),
            "accuracyMeters": .number(fix.reading.accuracyMeters.rounded()),
            "precise": .bool(fix.precise),
            "at": .string(ISO8601DateFormatter().string(from: fix.reading.at)),
        ]
        if let address = fix.address { result["address"] = .string(address) }
        return result
    }

    static func address(_ placemark: CLPlacemark) -> String? {
        let parts = [placemark.name, placemark.thoroughfare, placemark.subLocality, placemark.locality, placemark.administrativeArea, placemark.country]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
        var seen = Set<String>()
        let unique = parts.filter { seen.insert($0).inserted }
        return unique.isEmpty ? nil : unique.joined(separator: ", ")
    }

    public func readBack(_ delivery: DeviceActionDelivery, made: JSONObject?) async throws -> DeviceActionReading {
        .unreadable
    }
}

struct LocationFix: Sendable {
    let reading: LocationReading
    let precise: Bool
    let address: String?
}

extension CurrentLocator {
    static func fix() async -> LocationFix? {
        let locator = CurrentLocator()
        guard let reading = await locator.locate() else { return nil }
        return LocationFix(reading: reading, precise: locator.precise, address: await locator.address(of: reading))
    }
}
#endif
