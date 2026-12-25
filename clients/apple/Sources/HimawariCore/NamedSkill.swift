import Foundation

public struct NamedSkill: Codable, Sendable, Equatable, Identifiable {
    public let name: String
    public let title: String
    public let description: String

    public var id: String { name }

    public init(name: String, title: String, description: String = "") {
        self.name = name
        self.title = title
        self.description = description
    }

    public init?(_ skill: OwnerSkill) {
        guard skill.enabled, !skill.broken else { return nil }
        self.init(name: skill.name, title: skill.title, description: skill.description)
    }

    private static let opening = "<skill name=\""

    public static func compose(_ skill: NamedSkill?, text: String) -> String {
        guard let skill, MessageReply.isValidId(skill.name) else { return text }
        let title = MessageAttachments.cleanAttribute(skill.title)
        return "\(opening)\(skill.name)\" title=\"\(title)\"/>\n" + text
    }

    public static func split(_ raw: String) -> (skill: NamedSkill?, text: String) {
        guard raw.hasPrefix(opening), let close = raw.range(of: "/>"),
              let fields = MessageAttachments.attributes(of: "skill", in: String(raw[..<close.upperBound])),
              let name = fields["name"], MessageReply.isValidId(name), let title = fields["title"]
        else { return (nil, raw) }
        var rest = raw[close.upperBound...]
        if rest.hasPrefix("\n") { rest = rest.dropFirst() }
        return (NamedSkill(name: name, title: title.isEmpty ? name : title), String(rest))
    }

    public static func inMessage(_ raw: String) -> NamedSkill? {
        split(MessageReply.split(raw).text).skill
    }

    public static func words(_ raw: String) -> String {
        split(MessageReply.split(raw).text).text
    }

    public static func offered(for draft: String, from skills: [NamedSkill]) -> [NamedSkill] {
        guard let sought = sought(in: draft) else { return [] }
        guard !sought.isEmpty else { return skills }
        return skills.filter { skill in
            [skill.title, skill.name].contains { $0.localizedCaseInsensitiveContains(sought) }
        }
    }

    public static func sought(in draft: String) -> String? {
        guard draft.hasPrefix("/"), !draft.contains(where: \.isNewline) else { return nil }
        return draft.dropFirst().trimmingCharacters(in: .whitespaces)
    }
}
