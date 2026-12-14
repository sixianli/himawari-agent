import Foundation

public struct SharedPlace: Sendable, Equatable, Codable {
    public let latitude: Double
    public let longitude: Double
    public let accuracy: Double?
    public let address: String?

    public init(latitude: Double, longitude: Double, accuracy: Double? = nil, address: String? = nil) {
        self.latitude = latitude
        self.longitude = longitude
        self.accuracy = accuracy.flatMap { $0 >= 0 ? $0 : nil }
        self.address = address.map(MessageAttachments.cleanAttribute).flatMap { $0.isEmpty ? nil : $0 }
    }

    public var tag: String {
        var parts = [
            "lat=\"\(String(format: "%.5f", latitude))\"",
            "lon=\"\(String(format: "%.5f", longitude))\"",
        ]
        if let accuracy { parts.append("accuracy=\"\(String(format: "%.0f", accuracy))\"") }
        if let address { parts.append("address=\"\(address)\"") }
        return "<place " + parts.joined(separator: " ") + "/>"
    }

    public static func parse(_ part: String) -> SharedPlace? {
        guard let fields = MessageAttachments.attributes(of: "place", in: part),
              let latitude = fields["lat"].flatMap(Double.init), (-90...90).contains(latitude),
              let longitude = fields["lon"].flatMap(Double.init), (-180...180).contains(longitude)
        else { return nil }
        return SharedPlace(latitude: latitude, longitude: longitude, accuracy: fields["accuracy"].flatMap(Double.init), address: fields["address"])
    }
}
