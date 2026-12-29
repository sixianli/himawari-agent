import Foundation

public struct JSONField: Codable, Sendable, Equatable {
    public enum Role: String, Codable, Sendable {
        case content
        case origin
        case model
    }

    public let key: String
    public let label: String
    public let role: Role

    public init(key: String, label: String, role: Role = .content) {
        self.key = key
        self.label = label
        self.role = role
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = try container.decode(String.self, forKey: .key)
        label = try container.decode(String.self, forKey: .label)
        role = Role(rawValue: try container.decode(String.self, forKey: .role)) ?? .content
    }
}

public struct JSONReading: Sendable, Equatable {
    public let content: [JSONRow]
    public let origin: [JSONRow]
    public let document: JSONNode
    public let isCut: Bool
    public let hidesDetail: Bool

    public var isReadable: Bool { !content.isEmpty || !origin.isEmpty }

    public static func of(_ text: String, fields: [JSONField] = []) -> JSONReading? {
        guard let document = JSONNode.document(text)?.unpacked else { return nil }
        let rows = JSONRow.rows(of: document, fields: fields)
        let origins = Set(fields.filter { $0.role == .origin }.map { "/\($0.key)" })
        return JSONReading(
            content: opened(rows.filter { !origins.contains($0.id) }),
            origin: rows.filter { origins.contains($0.id) },
            document: document,
            isCut: text.hasSuffix(JSONNode.cutMark),
            hidesDetail: rows.count < document.children.count || document.children.contains(where: \.value.isBranch)
        )
    }

    public static func hasContent(_ text: String) -> Bool {
        !["", "{}", "[]", "null"].contains(text.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private static func opened(_ rows: [JSONRow]) -> [JSONRow] {
        guard rows.count == 1, case .group(let inner) = rows[0].value else { return rows }
        return opened(inner)
    }
}

public struct JSONRow: Sendable, Equatable, Identifiable {
    public enum Value: Sendable, Equatable {
        case text(String)
        case link(URL)
        case moment(Date)
        case flag(Bool)
        case group([JSONRow])
    }

    public enum Name: Sendable, Equatable {
        case label(String)
        case item(Int)
    }

    public let id: String
    public let name: Name
    public let value: Value

    public init(id: String, name: Name, value: Value) {
        self.id = id
        self.name = name
        self.value = value
    }

    public static func rows(of document: JSONNode, fields: [JSONField] = []) -> [JSONRow] {
        rows(in: document, at: "", words: JSONWords(fields))
    }

    private static func rows(in node: JSONNode, at path: String, words: JSONWords) -> [JSONRow] {
        switch node {
        case .object(let members):
            return words.arranged(members).compactMap { member in
                value(of: member.value, at: "\(path)/\(member.key)", words: words).map {
                    JSONRow(id: "\(path)/\(member.key)", name: .label(words.label(of: member.key)), value: $0)
                }
            }
        case .array(let items):
            return items.enumerated().compactMap { index, item in
                value(of: item, at: "\(path)/\(index)", words: words).map {
                    JSONRow(id: "\(path)/\(index)", name: ownTitle(of: item).map(Name.label) ?? .item(index + 1), value: $0)
                }
            }
        default:
            return value(of: node, at: path, words: words).map { [JSONRow(id: path, name: .item(1), value: $0)] } ?? []
        }
    }

    private static func value(of node: JSONNode, at path: String, words: JSONWords) -> Value? {
        guard !node.isBlank else { return nil }
        switch node {
        case .string(let text): return said(text)
        case .number(let digits): return .text(digits)
        case .bool(let on): return .flag(on)
        case .null: return nil
        case .array(let items) where !items.contains(where: \.isBranch):
            return .text(items.compactMap(plain).joined(separator: "\n"))
        case .object, .array:
            let inner = rows(in: node, at: path, words: words)
            return inner.isEmpty ? nil : .group(inner)
        }
    }

    private static func said(_ text: String) -> Value {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("https://") || trimmed.hasPrefix("http://"), !trimmed.contains(where: \.isWhitespace), let url = URL(string: trimmed) {
            return .link(url)
        }
        if trimmed.count < 40, let date = moment(trimmed) { return .moment(date) }
        return .text(trimmed)
    }

    private static func moment(_ text: String) -> Date? {
        guard text.contains("T"), text.first?.isNumber == true else { return nil }
        return (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))) ?? (try? Date(text, strategy: .iso8601))
    }

    private static func plain(_ node: JSONNode) -> String? {
        if case .string(let text) = node { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
        return node == .null ? nil : node.literal
    }

    private static func ownTitle(of node: JSONNode) -> String? {
        guard case .object(let members) = node else { return nil }
        for key in ["title", "name", "subject"] {
            if case .string(let title)? = members.first(where: { $0.key == key })?.value, !title.allSatisfy(\.isWhitespace) { return title }
        }
        return nil
    }
}

private struct JSONWords {
    private let fields: [String: (place: Int, field: JSONField)]

    init(_ fields: [JSONField]) {
        self.fields = Dictionary(fields.enumerated().map { ($0.element.key, ($0.offset, $0.element)) }, uniquingKeysWith: { first, _ in first })
    }

    func label(of key: String) -> String {
        guard let label = fields[key]?.field.label, !label.isEmpty else { return key }
        return label
    }

    func arranged(_ members: [JSONNode.Member]) -> [JSONNode.Member] {
        members.enumerated()
            .filter { fields[$0.element.key]?.field.role != .model }
            .sorted { (fields[$0.element.key]?.place ?? .max, $0.offset) < (fields[$1.element.key]?.place ?? .max, $1.offset) }
            .map(\.element)
    }
}
