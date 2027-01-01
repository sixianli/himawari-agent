import Foundation

public enum OutsideService: Hashable, Sendable, Encodable {
    case app(String)
    case chatApp(String)
    case site(String)

    private enum CodingKeys: String, CodingKey {
        case kind, name, host
    }

    public func encode(to encoder: any Encoder) throws {
        var asked = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .app(name):
            try asked.encode("app", forKey: .kind)
            try asked.encode(name, forKey: .name)
        case let .chatApp(name):
            try asked.encode("chat_app", forKey: .kind)
            try asked.encode(name, forKey: .name)
        case let .site(host):
            try asked.encode("site", forKey: .kind)
            try asked.encode(host, forKey: .host)
        }
    }

    public static func site(of address: String) -> OutsideService? {
        guard let host = URL(string: address)?.host?.lowercased(), !host.isEmpty else { return nil }
        return .site(host)
    }
}

public struct ServicePicture: Sendable, Equatable, Decodable {
    public let light: String
    public let dark: String?

    public init(light: String, dark: String?) {
        self.light = light
        self.dark = dark
    }
}

public struct ServiceLogoAnswer: Sendable, Equatable, Decodable {
    public let logo: ServicePicture?
    public let pending: Bool

    public init(logo: ServicePicture?, pending: Bool) {
        self.logo = logo
        self.pending = pending
    }
}

extension DeviceAPI {
    public func serviceLogo(_ service: OutsideService) async throws -> ServiceLogoAnswer {
        try decode(ServiceLogoAnswer.self, try await http.send(DeviceRequest(method: "POST", path: "services/logo", body: try JSONEncoder().encode(service))))
    }
}
