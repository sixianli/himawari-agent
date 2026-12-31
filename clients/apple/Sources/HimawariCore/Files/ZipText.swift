import Foundation
#if canImport(Compression)
import Compression
#endif

struct ZipArchive {
    struct Entry: Equatable {
        let name: String
        let method: Int
        let packed: Int
        let size: Int
        let start: Int
    }

    private static let endSignature = 0x0605_4b50
    private static let entrySignature = 0x0201_4b50
    private static let endBytes = 22
    private static let entryBytes = 46
    private static let headerBytes = 30
    private static let commentMaximum = 0xffff
    private static let stored = 0
    private static let deflated = 8

    let entries: [Entry]
    private let data: Data

    init?(_ data: Data) {
        let data = data.startIndex == 0 ? data : Data(data)
        self.data = data
        guard data.count >= Self.endBytes else { return nil }
        let earliest = max(data.count - Self.endBytes - Self.commentMaximum, 0)
        guard let end = stride(from: data.count - Self.endBytes, through: earliest, by: -1).first(where: { Self.long(data, $0) == Self.endSignature }) else { return nil }
        var place = Self.long(data, end + 16)
        var found: [Entry] = []
        for _ in 0 ..< Self.short(data, end + 10) {
            guard place + Self.entryBytes <= data.count, Self.long(data, place) == Self.entrySignature else { return nil }
            let nameBytes = Self.short(data, place + 28)
            let next = place + Self.entryBytes + nameBytes + Self.short(data, place + 30) + Self.short(data, place + 32)
            guard next <= data.count else { return nil }
            let name = String(decoding: data[(place + Self.entryBytes) ..< (place + Self.entryBytes + nameBytes)], as: UTF8.self)
            found.append(Entry(name: name, method: Self.short(data, place + 10), packed: Self.long(data, place + 20), size: Self.long(data, place + 24), start: Self.long(data, place + 42)))
            place = next
        }
        entries = found
    }

    func read(_ entry: Entry, maximum: Int) -> Data? {
        guard entry.size <= maximum, entry.start + Self.headerBytes <= data.count else { return nil }
        let start = entry.start + Self.headerBytes + Self.short(data, entry.start + 26) + Self.short(data, entry.start + 28)
        guard start + entry.packed <= data.count else { return nil }
        let packed = data[start ..< start + entry.packed]
        switch entry.method {
        case Self.stored: return Data(packed)
        case Self.deflated: return Self.inflate(Data(packed), size: entry.size)
        default: return nil
        }
    }

    private static func inflate(_ packed: Data, size: Int) -> Data? {
        guard size > 0 else { return Data() }
        #if canImport(Compression)
        var plain = Data(count: size)
        let written = plain.withUnsafeMutableBytes { target in
            packed.withUnsafeBytes { source in
                compression_decode_buffer(
                    target.bindMemory(to: UInt8.self).baseAddress!, size,
                    source.bindMemory(to: UInt8.self).baseAddress!, packed.count, nil, COMPRESSION_ZLIB
                )
            }
        }
        return written == size ? plain : nil
        #else
        return nil
        #endif
    }

    private static func short(_ data: Data, _ at: Int) -> Int {
        Int(data[at]) | Int(data[at + 1]) << 8
    }

    private static func long(_ data: Data, _ at: Int) -> Int {
        short(data, at) | short(data, at + 2) << 16
    }
}

public enum OfficeText {
    public static let types: Set<String> = ["docx", "xlsx", "pptx"]
    static let partMaximum = 64 << 20

    public static func read(_ data: Data, type: String) -> String? {
        guard let archive = ZipArchive(data) else { return nil }
        let wanted: (String) -> Bool = switch type {
        case "docx": { $0.hasPrefix("word/") && isBody($0, ["document", "header", "footer", "footnotes", "endnotes", "comments"]) }
        case "xlsx": { $0 == "xl/sharedStrings.xml" || $0 == "xl/workbook.xml" || $0.hasPrefix("xl/worksheets/sheet") || $0.hasPrefix("xl/comments") }
        case "pptx": { $0.hasPrefix("ppt/slides/slide") || $0.hasPrefix("ppt/notesSlides/notesSlide") }
        default: { _ in false }
        }
        let parts = archive.entries.filter { $0.name.hasSuffix(".xml") && wanted($0.name) }
            .sorted { $0.name.compare($1.name, options: .numeric) == .orderedAscending }
        guard !parts.isEmpty else { return nil }
        var text: [String] = []
        for part in parts {
            guard let xml = archive.read(part, maximum: partMaximum) else { return nil }
            text.append(OfficeXML.words(in: xml))
        }
        return text.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    private static func isBody(_ name: String, _ kinds: [String]) -> Bool {
        let file = name.dropFirst("word/".count)
        return !file.contains("/") && kinds.contains { file.hasPrefix($0) }
    }
}

enum OfficeXML {
    private static let lineEnds: Set<Substring> = ["p", "si", "row", "br", "tr"]

    static func words(in xml: Data) -> String {
        let text = String(decoding: xml, as: UTF8.self)
        var out = ""
        var keeping = false
        var cellIsNumber = false
        var rest = text[...]
        while let open = rest.firstIndex(of: "<") {
            if keeping { out += plain(rest[..<open]) }
            guard let close = rest[open...].firstIndex(of: ">") else { break }
            let tag = rest[rest.index(after: open) ..< close]
            rest = rest[rest.index(after: close)...]
            let ends = tag.hasPrefix("/")
            let name = local(ends ? tag.dropFirst() : tag)
            let isEmpty = tag.hasSuffix("/")
            if name == "t" { keeping = !ends && !isEmpty }
            if name == "c", !ends { cellIsNumber = !tag.contains("t=\"s\"") }
            if name == "v" { keeping = !ends && !isEmpty && cellIsNumber }
            if name == "sheet", !ends, let label = attribute("name", in: tag) { out += plain(label) + "\n" }
            if name == "tab" || (name == "c" && ends) { out += "\t" }
            if lineEnds.contains(name), ends || isEmpty { out += "\n" }
        }
        return out.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    private static func local(_ tag: Substring) -> Substring {
        let name = tag.prefix { !$0.isWhitespace && $0 != "/" }
        return name.firstIndex(of: ":").map { name[name.index(after: $0)...] } ?? name
    }

    private static func attribute(_ key: String, in tag: Substring) -> Substring? {
        guard let found = tag.range(of: " \(key)=\"") else { return nil }
        let value = tag[found.upperBound...]
        return value.firstIndex(of: "\"").map { value[..<$0] }
    }

    private static func plain(_ escaped: Substring) -> String {
        guard escaped.contains("&") else { return String(escaped) }
        var out = ""
        var rest = escaped
        while let mark = rest.firstIndex(of: "&") {
            out += rest[..<mark]
            rest = rest[mark...]
            guard let end = rest.firstIndex(of: ";"), let character = entity(rest[rest.index(after: rest.startIndex) ..< end]) else {
                out.append("&")
                rest = rest.dropFirst()
                continue
            }
            out.append(character)
            rest = rest[rest.index(after: end)...]
        }
        return out + rest
    }

    private static func entity(_ name: Substring) -> Character? {
        switch name {
        case "amp": return "&"
        case "lt": return "<"
        case "gt": return ">"
        case "quot": return "\""
        case "apos": return "'"
        default:
            guard name.hasPrefix("#") else { return nil }
            let code = name.dropFirst()
            let value = code.hasPrefix("x") ? UInt32(code.dropFirst(), radix: 16) : UInt32(code)
            return value.flatMap(Unicode.Scalar.init).map(Character.init)
        }
    }
}
