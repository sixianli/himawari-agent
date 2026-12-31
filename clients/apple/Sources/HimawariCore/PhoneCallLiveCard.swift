import Foundation

public struct PhoneCallLiveState: Codable, Hashable, Sendable {
    public enum Phase: String, Codable, Sendable, CaseIterable {
        case dialing
        case talking
        case asking
        case yours
        case over
    }

    public var phase: Phase
    public var talkingSince: Int?

    public init(phase: Phase, talkingSince: Int?) {
        self.phase = phase
        self.talkingSince = talkingSince
    }

    public var startedAt: Date? {
        phase == .over ? nil : talkingSince.map { Date(timeIntervalSince1970: TimeInterval($0)) }
    }
}

public enum PhoneCallLink {
    static let scheme = "himawari"
    static let host = "phone-call"

    public static func url(_ opening: PhoneCallOpening) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = host
        parts.path = "/\(opening.callId)"
        parts.queryItems = [URLQueryItem(name: "shop", value: opening.shop)]
        return parts.url
    }

    public static func opening(in url: URL) -> PhoneCallOpening? {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false), parts.scheme == scheme, parts.host == host else { return nil }
        let callId = String(parts.path.dropFirst())
        guard !callId.isEmpty, !callId.contains("/"), let shop = parts.queryItems?.first(where: { $0.name == "shop" })?.value else { return nil }
        return PhoneCallOpening(callId: callId, shop: shop)
    }
}
