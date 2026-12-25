import CoreLocation
import Foundation
import HimawariCore
#if canImport(Contacts)
import Contacts
#endif

public struct PlaceOnMap: Sendable, Equatable {
    public let address: String?
    public let timeZone: String?

    public init(address: String?, timeZone: String?) {
        self.address = address
        self.timeZone = timeZone
    }

    @MainActor
    static func look(at spot: PlaceSpot) async -> PlaceOnMap? {
        let location = CLLocation(latitude: spot.latitude, longitude: spot.longitude)
        guard let placemark = try? await CLGeocoder().reverseGeocodeLocation(location).first else { return nil }
        return PlaceOnMap(address: mailingAddress(placemark), timeZone: placemark.timeZone?.identifier)
    }

    private static func mailingAddress(_ placemark: CLPlacemark) -> String? {
        #if canImport(Contacts)
        if let postal = placemark.postalAddress {
            let lines = CNPostalAddressFormatter.string(from: postal, style: .mailingAddress)
            if !lines.isEmpty { return lines }
        }
        #endif
        return placemark.name
    }
}
