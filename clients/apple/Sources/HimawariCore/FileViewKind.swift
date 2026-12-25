import Foundation

public enum FileViewKind: Equatable, Sendable, CaseIterable {
    case markdown
    case html
    case text
    case json
    case csv
    case image
    case pdf
    case audio
    case video
    case system

    public static let textPreviewLimitBytes = 1_048_576

    public var hidesChromeOnTap: Bool {
        switch self {
        case .image, .pdf: true
        default: false
        }
    }

    public var hasSourceToggle: Bool { self == .markdown || self == .html }

    public var sharesAsPDF: Bool { self == .markdown || self == .html }

    public var findsInPlace: Bool {
        switch self {
        case .html, .text, .pdf: true
        default: false
        }
    }

    public var findsInSource: Bool { self == .markdown || self == .json }

    public var canCopyText: Bool {
        switch self {
        case .markdown, .html, .text, .json, .csv: true
        default: false
        }
    }

    public var readsAsText: Bool {
        switch self {
        case .markdown, .html, .text, .json, .csv: true
        default: false
        }
    }

    public static func classify(name: String, mediaType: String, ownerKind: OwnerFile.Kind? = nil) -> FileViewKind {
        let media = mediaType.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        let ext = (name as NSString).pathExtension.lowercased()
        if let found = byMediaType(media) ?? byExtension(ext) { return found }
        if let ownerKind {
            switch ownerKind {
            case .code, .document, .data: return .text
            case .web: return .html
            case .image: return .image
            case .pdf: return .pdf
            case .other: break
            }
        }
        return media.hasPrefix("text/") ? .text : .system
    }

    private static func byMediaType(_ media: String) -> FileViewKind? {
        switch media {
        case "text/markdown", "text/x-markdown": return .markdown
        case "text/html", "application/xhtml+xml", "image/svg+xml": return .html
        case "text/csv", "text/tab-separated-values": return .csv
        case "application/pdf": return .pdf
        case "application/json", "application/x-ndjson", "application/jsonl": return .json
        case "application/xml", "application/x-yaml", "application/yaml", "application/javascript", "application/typescript", "application/x-sh", "application/sql", "application/toml":
            return .text
        default: break
        }
        if media.hasPrefix("image/") { return .image }
        if media.hasPrefix("audio/") { return .audio }
        if media.hasPrefix("video/") { return .video }
        return nil
    }

    private static let extensions: [String: FileViewKind] = {
        var table: [String: FileViewKind] = [:]
        func add(_ kind: FileViewKind, _ list: String) {
            for item in list.split(separator: " ") { table[String(item)] = kind }
        }
        add(.markdown, "md markdown mdown mkd")
        add(.html, "html htm xhtml svg")
        add(.csv, "csv tsv")
        add(.pdf, "pdf")
        add(.image, "png jpg jpeg gif heic heif webp bmp tiff tif")
        add(.audio, "mp3 m4a wav aac flac aiff caf ogg")
        add(.video, "mp4 mov m4v avi mkv webm")
        add(.text, "txt text log yaml yml toml xml ini cfg conf env swift py js mjs cjs ts tsx jsx java kt go rs rb php c h cc cpp hpp cs m mm sh bash zsh sql css scss lua r pl dart vue svelte tex rtf diff patch")
        add(.json, "json jsonl ndjson")
        add(.system, "doc docx xls xlsx ppt pptx key numbers pages odt ods odp")
        return table
    }()

    private static func byExtension(_ ext: String) -> FileViewKind? {
        extensions[ext]
    }
}

public enum FileTextPreview {
    public struct Result: Equatable, Sendable {
        public let text: String
        public let shownBytes: Int
        public let totalBytes: Int
        public var truncated: Bool { shownBytes < totalBytes }
        public var remainingBytes: Int { totalBytes - shownBytes }
    }

    public static func read(_ data: Data, totalBytes: Int? = nil, limit: Int = FileViewKind.textPreviewLimitBytes) -> Result? {
        let total = totalBytes ?? data.count
        let head = data.prefix(limit)
        if let text = String(data: head, encoding: .utf8) {
            return Result(text: text, shownBytes: head.count, totalBytes: total)
        }
        var trimmed = Data(head)
        for _ in 0..<3 where !trimmed.isEmpty {
            trimmed.removeLast()
            if let text = String(data: trimmed, encoding: .utf8) {
                return Result(text: text, shownBytes: trimmed.count, totalBytes: total)
            }
        }
        return nil
    }
}

public enum CSVRows {
    public static func parse(_ text: String, delimiter: Character? = nil) -> [[String]] {
        let separator = delimiter ?? guessDelimiter(text)
        var rows: [[String]] = []
        var row: [String] = []
        var field = ""
        var quoted = false
        var previous: Character?
        let characters = Array(text)
        var index = 0
        while index < characters.count {
            let character = characters[index]
            if quoted {
                if character == "\"" {
                    if index + 1 < characters.count, characters[index + 1] == "\"" {
                        field.append("\"")
                        index += 1
                    } else {
                        quoted = false
                    }
                } else {
                    field.append(character)
                }
            } else if character == "\"" && field.isEmpty {
                quoted = true
            } else if character == separator {
                row.append(field)
                field = ""
            } else if character == "\n" || character == "\r\n" {
                row.append(field)
                field = ""
                rows.append(row)
                row = []
            } else if character == "\r" {
            } else {
                field.append(character)
            }
            previous = character
            index += 1
        }
        if !field.isEmpty || !row.isEmpty || previous != nil && previous != "\n" && previous != "\r\n" {
            row.append(field)
            rows.append(row)
        }
        return rows.filter { !($0.count == 1 && $0[0].isEmpty) }
    }

    private static func guessDelimiter(_ text: String) -> Character {
        let firstLine = text.prefix { $0 != "\n" && $0 != "\r\n" }
        let tabs = firstLine.filter { $0 == "\t" }.count
        let commas = firstLine.filter { $0 == "," }.count
        return tabs > commas ? "\t" : ","
    }
}
