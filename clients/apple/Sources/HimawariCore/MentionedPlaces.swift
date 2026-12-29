import Foundation

public struct MentionedPlace: Sendable, Equatable {
    public let words: String
    public let url: URL

    public init(words: String, url: URL) {
        self.words = words
        self.url = url
    }
}

public enum MentionedPlaces {
    private static let shortest = 2

    public static func linking(_ text: String, _ places: [MentionedPlace]) -> String {
        guard !places.isEmpty, let kept = try? Regex(#"(?s)```.*?(```|$)|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)|https?://\S+"#) else { return text }
        var taken = text.ranges(of: kept)
        var found: [(range: Range<String.Index>, url: URL)] = []
        for place in places.sorted(by: { $0.words.count > $1.words.count }) where place.words.count >= shortest && !place.words.contains(where: { "[]\n`*_".contains($0) }) {
            guard let range = text.ranges(of: place.words).first(where: { range in !taken.contains { $0.overlaps(range) } }) else { continue }
            taken.append(range)
            found.append((range, place.url))
        }
        var linked = text
        for (range, url) in found.sorted(by: { $0.range.lowerBound > $1.range.lowerBound }) {
            linked.replaceSubrange(range, with: "[\(text[range])](\(url.absoluteString))")
        }
        return linked
    }
}

public struct ProjectLinePlace: Sendable, Hashable, Identifiable {
    private static let scheme = "himawari-project-line"
    public let projectId: String
    public let threadId: String
    public var id: String { threadId }

    public init(projectId: String, threadId: String) {
        self.projectId = projectId
        self.threadId = threadId
    }

    public init?(_ url: URL) {
        guard url.scheme == Self.scheme, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let projectId = items.first(where: { $0.name == "project" })?.value,
              let threadId = items.first(where: { $0.name == "thread" })?.value
        else { return nil }
        self.init(projectId: projectId, threadId: threadId)
    }

    public var url: URL? {
        var parts = URLComponents()
        parts.scheme = Self.scheme
        parts.host = "line"
        parts.queryItems = [URLQueryItem(name: "project", value: projectId), URLQueryItem(name: "thread", value: threadId)]
        return parts.url
    }
}

extension ProjectPage {
    public var mentionedPlaces: [MentionedPlace] {
        lines.compactMap { line in
            guard let threadId = line.threadId, let url = ProjectLinePlace(projectId: projectId, threadId: threadId).url else { return nil }
            return MentionedPlace(words: line.title, url: url)
        }
    }
}
