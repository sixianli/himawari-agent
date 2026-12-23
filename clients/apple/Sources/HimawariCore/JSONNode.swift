import Foundation

public indirect enum JSONNode: Sendable, Equatable {
    public struct Member: Sendable, Equatable {
        public let key: String
        public let value: JSONNode

        public init(_ key: String, _ value: JSONNode) {
            self.key = key
            self.value = value
        }
    }

    case object([Member])
    case array([JSONNode])
    case string(String)
    case number(String)
    case bool(Bool)
    case null

    public static let cutMark = "\n[… truncated]"

    public static func document(_ text: String) -> JSONNode? {
        let cut = text.hasSuffix(cutMark)
        let body = cut ? String(text.dropLast(cutMark.count)) : text
        guard let first = body.first(where: { !$0.isWhitespace }), first == "{" || first == "[" else { return nil }
        var reader = JSONReader(body, acceptsCut: cut)
        if let whole = reader.document() { return whole }
        guard first == "{" else { return nil }
        let lines = body.split(whereSeparator: \.isNewline)
        guard lines.count > 1 else { return nil }
        var rows: [JSONNode] = []
        for line in lines {
            var reader = JSONReader(String(line), acceptsCut: false)
            guard let row = reader.document() else { return nil }
            rows.append(row)
        }
        return .array(rows)
    }

    public static func laidOut(_ text: String) -> String? {
        guard !text.contains("\n "), !text.contains("\n\t"), let document = document(text) else { return nil }
        let formatted = document.formatted()
        return formatted == text ? nil : formatted
    }

    public var unpacked: JSONNode {
        switch self {
        case .object(let members): .object(members.map { Member($0.key, $0.value.unpacked) })
        case .array(let items): .array(items.map(\.unpacked))
        case .string(let text): JSONNode.document(text)?.unpacked ?? self
        default: self
        }
    }

    public var children: [(key: String?, value: JSONNode)] {
        switch self {
        case .object(let members): members.map { ($0.key, $0.value) }
        case .array(let items): items.map { (nil, $0) }
        default: []
        }
    }

    public var isBranch: Bool {
        switch self {
        case .object, .array: true
        default: false
        }
    }

    public var isBlank: Bool {
        switch self {
        case .object(let members): members.isEmpty
        case .array(let items): items.isEmpty
        case .string(let text): text.allSatisfy(\.isWhitespace)
        case .null: true
        default: false
        }
    }

    public var literal: String {
        switch self {
        case .string(let text): JSONNode.quoted(text)
        case .number(let digits): digits
        case .bool(let on): on ? "true" : "false"
        case .null: "null"
        case .object, .array: formatted()
        }
    }

    public func formatted(indent: Int = 0) -> String {
        let inner = String(repeating: "  ", count: indent + 1)
        let outer = String(repeating: "  ", count: indent)
        switch self {
        case .object(let members):
            guard !members.isEmpty else { return "{}" }
            return "{\n" + members.map { "\(inner)\(JSONNode.quoted($0.key)): \($0.value.formatted(indent: indent + 1))" }.joined(separator: ",\n") + "\n\(outer)}"
        case .array(let items):
            guard !items.isEmpty else { return "[]" }
            return "[\n" + items.map { inner + $0.formatted(indent: indent + 1) }.joined(separator: ",\n") + "\n\(outer)]"
        default:
            return literal
        }
    }

    static func quoted(_ text: String) -> String {
        var quoted = "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": quoted += "\\\""
            case "\\": quoted += "\\\\"
            case "\n": quoted += "\\n"
            case "\r": quoted += "\\r"
            case "\t": quoted += "\\t"
            case "\u{8}": quoted += "\\b"
            case "\u{c}": quoted += "\\f"
            case _ where scalar.value < 0x20:
                let hex = String(scalar.value, radix: 16)
                quoted += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
            default: quoted.unicodeScalars.append(scalar)
            }
        }
        return quoted + "\""
    }
}

private struct JSONReader {
    private static let deepest = 200

    private let bytes: [UInt8]
    private let acceptsCut: Bool
    private var at = 0
    private var ranOut = false

    init(_ text: String, acceptsCut: Bool) {
        bytes = Array(text.utf8)
        self.acceptsCut = acceptsCut
    }

    mutating func document() -> JSONNode? {
        guard let node = value(depth: 0) else { return nil }
        skipBlanks()
        return at == bytes.count ? node : nil
    }

    private mutating func skipBlanks() {
        while at < bytes.count, [0x20, 0x0A, 0x0D, 0x09].contains(bytes[at]) { at += 1 }
    }

    private mutating func take(_ character: Character) -> Bool {
        skipBlanks()
        guard at < bytes.count, bytes[at] == character.asciiValue else { return false }
        at += 1
        return true
    }

    private mutating func isCutHere() -> Bool {
        skipBlanks()
        guard acceptsCut, at == bytes.count else { return false }
        ranOut = true
        return true
    }

    private mutating func value(depth: Int) -> JSONNode? {
        guard depth < Self.deepest else { return nil }
        skipBlanks()
        guard at < bytes.count else { return nil }
        switch bytes[at] {
        case UInt8(ascii: "{"): return object(depth: depth)
        case UInt8(ascii: "["): return array(depth: depth)
        case UInt8(ascii: "\""): return string().map { .string($0) }
        case UInt8(ascii: "t"): return word("true", .bool(true))
        case UInt8(ascii: "f"): return word("false", .bool(false))
        case UInt8(ascii: "n"): return word("null", .null)
        default: return number()
        }
    }

    private mutating func object(depth: Int) -> JSONNode? {
        at += 1
        var members: [JSONNode.Member] = []
        if take("}") { return .object([]) }
        while true {
            if isCutHere() { return .object(members) }
            guard at < bytes.count, bytes[at] == UInt8(ascii: "\""), let key = string() else { return nil }
            if ranOut || isCutHere() { return .object(members) }
            guard take(":") else { return nil }
            if isCutHere() { return .object(members) }
            guard let value = value(depth: depth + 1) else { return ranOut ? .object(members) : nil }
            members.append(JSONNode.Member(key, value))
            if ranOut || isCutHere() { return .object(members) }
            if take(",") { continue }
            return take("}") ? .object(members) : nil
        }
    }

    private mutating func array(depth: Int) -> JSONNode? {
        at += 1
        var items: [JSONNode] = []
        if take("]") { return .array([]) }
        while true {
            if isCutHere() { return .array(items) }
            guard let value = value(depth: depth + 1) else { return ranOut ? .array(items) : nil }
            items.append(value)
            if ranOut || isCutHere() { return .array(items) }
            if take(",") { continue }
            return take("]") ? .array(items) : nil
        }
    }

    private mutating func word(_ spelled: String, _ node: JSONNode) -> JSONNode? {
        let expected = Array(spelled.utf8)
        let rest = bytes[at...].prefix(expected.count)
        if Array(rest) == expected {
            at += expected.count
            return node
        }
        if acceptsCut, at + rest.count == bytes.count, expected.starts(with: rest) {
            at = bytes.count
            ranOut = true
        }
        return nil
    }

    private mutating func number() -> JSONNode? {
        let start = at
        while at < bytes.count, "+-.eE0123456789".utf8.contains(bytes[at]) { at += 1 }
        let digits = String(decoding: bytes[start..<at], as: UTF8.self)
        guard digits.first?.isNumber == true || digits.hasPrefix("-"), Double(digits) != nil else {
            if acceptsCut, at == bytes.count { ranOut = true }
            return nil
        }
        return .number(digits)
    }

    private mutating func string() -> String? {
        at += 1
        var text: [UInt8] = []
        while at < bytes.count {
            let byte = bytes[at]
            at += 1
            switch byte {
            case UInt8(ascii: "\""):
                return String(decoding: text, as: UTF8.self)
            case UInt8(ascii: "\\"):
                guard at < bytes.count else { return cut(text) }
                let escaped = bytes[at]
                at += 1
                switch escaped {
                case UInt8(ascii: "n"): text.append(0x0A)
                case UInt8(ascii: "t"): text.append(0x09)
                case UInt8(ascii: "r"): text.append(0x0D)
                case UInt8(ascii: "b"): text.append(0x08)
                case UInt8(ascii: "f"): text.append(0x0C)
                case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): text.append(escaped)
                case UInt8(ascii: "u"):
                    guard let unit = hexUnit() else { return at >= bytes.count ? cut(text) : nil }
                    text.append(contentsOf: String(scalar(startingWith: unit)).utf8)
                default: return nil
                }
            case 0..<0x20:
                return nil
            default:
                text.append(byte)
            }
        }
        return cut(text)
    }

    private mutating func cut(_ text: [UInt8]) -> String? {
        guard acceptsCut else { return nil }
        at = bytes.count
        ranOut = true
        return String(decoding: text, as: UTF8.self)
    }

    private mutating func hexUnit() -> UInt32? {
        guard at + 4 <= bytes.count else {
            at = bytes.count
            return nil
        }
        guard let unit = UInt32(String(decoding: bytes[at..<(at + 4)], as: UTF8.self), radix: 16) else { return nil }
        at += 4
        return unit
    }

    private mutating func scalar(startingWith unit: UInt32) -> Unicode.Scalar {
        guard (0xD800..<0xDC00).contains(unit) else { return Unicode.Scalar(unit) ?? "\u{FFFD}" }
        guard at + 6 <= bytes.count, bytes[at] == UInt8(ascii: "\\"), bytes[at + 1] == UInt8(ascii: "u") else { return "\u{FFFD}" }
        let start = at
        at += 2
        guard let low = hexUnit(), (0xDC00..<0xE000).contains(low) else {
            at = start
            return "\u{FFFD}"
        }
        return Unicode.Scalar(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)) ?? "\u{FFFD}"
    }
}
