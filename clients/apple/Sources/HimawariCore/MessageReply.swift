import Foundation

public enum MessageReply {
    public static func compose(replyingTo messageId: String?, picked: PickedWords? = nil, text: String) -> String {
        guard let messageId, isValidId(messageId) else { return text }
        let place = picked.map { " from=\"\($0.from)\" until=\"\($0.until)\"" } ?? ""
        return "<reply to=\"\(messageId)\"\(place)/>\n" + text
    }

    public static func split(_ raw: String) -> (replyTo: String?, picked: PickedWords?, text: String) {
        let whole = (nil as String?, nil as PickedWords?, raw)
        guard raw.hasPrefix("<reply to=\""), let close = raw.range(of: "/>"),
              let fields = MessageAttachments.attributes(of: "reply", in: String(raw[..<close.upperBound])),
              let id = fields["to"], isValidId(id)
        else { return whole }
        var picked: PickedWords?
        if fields.count > 1 {
            guard fields.count == 3, let from = fields["from"].flatMap(Int.init), let until = fields["until"].flatMap(Int.init), from >= 0 else { return whole }
            picked = PickedWords(from: from, until: until)
        }
        var rest = raw[close.upperBound...]
        if rest.hasPrefix("\n") { rest = rest.dropFirst() }
        return (id, picked, String(rest))
    }

    static let quotedCharacters = 600

    private static let quoted = TextMemo<String>(limit: 400)

    public static func quoteLine(_ raw: String) -> String {
        quoted.value(for: raw, make: madeQuoteLine)
    }

    private static func madeQuoteLine(_ raw: String) -> String {
        let shown = MessageAttachments.shown(raw)
        let body = shown.text.isEmpty ? (shown.attachments.first?.name ?? NamedSkill.inMessage(raw)?.title ?? "") : String(shown.text.prefix(quotedCharacters))
        let linked = body.replacingOccurrences(of: #"!?\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
        let plain = linked.replacingOccurrences(of: #"[#*_`>~|]"#, with: "", options: .regularExpression)
        return plain.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func isValidId(_ id: String) -> Bool {
        !id.isEmpty && id.unicodeScalars.allSatisfy { scalar in
            CharacterSet.alphanumerics.contains(scalar) && scalar.isASCII || "_.:-".unicodeScalars.contains(scalar)
        }
    }
}
