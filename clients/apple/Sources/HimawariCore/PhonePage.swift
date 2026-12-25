import Foundation

public struct PhonePage: Sendable, Equatable {
    public let title: String
    public let url: URL
    public let text: String

    public init?(title: String, url: URL, text: String) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard Self.opens(url), !text.isEmpty else { return nil }
        self.title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        self.url = url
        self.text = text
    }

    public static func opens(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "") && url.host?.isEmpty == false
    }

    public static func site(_ url: URL) -> String {
        let host = url.host ?? ""
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    public var address: String {
        var parts = URLComponents()
        parts.scheme = url.scheme
        parts.host = url.host
        parts.port = url.port
        parts.path = url.path
        return parts.string ?? Self.site(url)
    }

    public var fileName: String { "\(Self.site(url)).txt" }

    public var fileText: String {
        [title, address, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }
}
