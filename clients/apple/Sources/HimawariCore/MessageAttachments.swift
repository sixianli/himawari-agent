import Foundation

public enum AttachmentKind: String, Codable, Sendable, CaseIterable {
    case text
    case pdf
    case word
    case excel
    case powerpoint
    case image
    case file
}

public struct MessageAttachment: Codable, Sendable, Equatable {
    public let name: String
    public let ref: String
    public let bytes: Int
    public let kind: AttachmentKind
    public let original: String?
    public let keepsOriginal: Bool

    public init(name: String, ref: String, bytes: Int, kind: AttachmentKind) {
        self.name = MessageAttachments.cleanName(name)
        self.ref = ref
        self.bytes = bytes
        self.kind = kind
        self.original = nil
        self.keepsOriginal = false
    }

    public init(name: String, ref: String, bytes: Int, kind: AttachmentKind, original: String?) {
        self.name = MessageAttachments.cleanName(name)
        self.ref = ref
        self.bytes = bytes
        self.kind = kind
        self.original = original
        self.keepsOriginal = true
    }

    enum CodingKeys: String, CodingKey {
        case name, ref, bytes, kind, original
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let name = try container.decode(String.self, forKey: .name)
        let ref = try container.decode(String.self, forKey: .ref)
        let bytes = try container.decode(Int.self, forKey: .bytes)
        let kind = try container.decode(AttachmentKind.self, forKey: .kind)
        if container.contains(.original) {
            self.init(name: name, ref: ref, bytes: bytes, kind: kind, original: try container.decodeIfPresent(String.self, forKey: .original))
        } else {
            self.init(name: name, ref: ref, bytes: bytes, kind: kind)
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(name, forKey: .name)
        try container.encode(ref, forKey: .ref)
        try container.encode(bytes, forKey: .bytes)
        try container.encode(kind, forKey: .kind)
        if keepsOriginal { try container.encode(original, forKey: .original) }
    }

    public var tag: String {
        let original = keepsOriginal ? " original=\"\(self.original ?? "")\"" : ""
        return "<file name=\"\(name)\" ref=\"\(ref)\" bytes=\"\(bytes)\" kind=\"\(kind.rawValue)\"\(original)/>"
    }
}

public enum MessageAttachments {
    public static let fallbackName = "file"

    public static func cleanName(_ name: String) -> String {
        let banned = Set("\"<>\r\n".unicodeScalars)
        let removed = String(String.UnicodeScalarView(name.unicodeScalars.filter { !banned.contains($0) }))
        let trimmed = removed.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? fallbackName : trimmed
    }

    public static func compose(text: String, attachments: [MessageAttachment], places: [SharedPlace] = []) -> String {
        ((text.isEmpty ? [] : [text]) + attachments.map(\.tag) + places.map(\.tag)).joined(separator: "\n\n")
    }

    public static func fits(text: String, attachments: [MessageAttachment], places: [SharedPlace] = [], limits: AttachmentLimits) -> Bool {
        attachments.count + places.count <= limits.perMessage && compose(text: text, attachments: attachments, places: places).utf16.count <= limits.messageCharacters
    }
}
