import Foundation

public struct HandoverPhrase: Codable, Sendable, Equatable {
    public let site: String
    public let text: String
    public let usedAt: Date
}

public struct HandoverPhrases: Sendable {
    static let name = "handover-phrases"
    public static let maximumKept = 100

    private let store: LocalStore

    public init(store: LocalStore) {
        self.store = store
    }

    public func recent(for contents: [HandoverContent]) -> [String] {
        guard let site = Self.site(of: contents) else { return [] }
        return load().filter { $0.site == site }.map(\.text)
    }

    public func remember(_ handover: Handover, at moment: Date) {
        guard let text = handover.request, let site = Self.site(of: handover.contents) else { return }
        let phrase = HandoverPhrase(site: site, text: text, usedAt: moment)
        let others = load().filter { $0.site != site || $0.text != text }
        let kept = ([phrase] + others).sorted { $0.usedAt > $1.usedAt }.prefix(Self.maximumKept)
        guard let data = try? JSONEncoder().encode(Array(kept)) else { return }
        try? store.write(Self.name, data)
    }

    public func forget() throws {
        try store.write(Self.name, nil)
    }

    private func load() -> [HandoverPhrase] {
        store.read(Self.name).flatMap { try? JSONDecoder().decode([HandoverPhrase].self, from: $0) } ?? []
    }

    static func site(of contents: [HandoverContent]) -> String? {
        contents.lazy.compactMap(\.site).first
    }
}

extension HandoverContent {
    var site: String? {
        guard let host = (host ?? linkInText?.host)?.lowercased(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst("www.".count)) : host
    }

    private var linkInText: URL? {
        guard case let .text(text) = self else { return nil }
        return text.split(whereSeparator: \.isWhitespace).lazy
            .compactMap { URL(string: String($0)) }
            .first { ["http", "https"].contains($0.scheme?.lowercased()) && $0.host != nil }
    }
}
