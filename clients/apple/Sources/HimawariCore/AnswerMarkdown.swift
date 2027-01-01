import Foundation

public enum AnswerBlock: Equatable, Sendable {
    case paragraph(String)
    case heading(level: Int, text: String)
    case list([AnswerListItem])
    case quote(String)
    case code(language: String?, text: String)
    case table(header: [String], rows: [[String]])
    case rule
    case drawing(AnswerDrawing)
}

public struct AnswerListItem: Equatable, Sendable {
    public enum Marker: Equatable, Sendable {
        case bullet
        case number(Int)
    }

    public let marker: Marker
    public let depth: Int
    public let text: String

    public init(_ marker: Marker, depth: Int = 0, _ text: String) {
        self.marker = marker
        self.depth = depth
        self.text = text
    }

    public var sign: String {
        switch marker {
        case .bullet: depth == 0 ? "•" : "–"
        case let .number(number): "\(number)."
        }
    }

    public var isBullet: Bool { marker == .bullet }
}

public enum AnswerMarkdown {
    private static let parsed = TextMemo<[AnswerBlock]>(limit: 400)

    public static func blocks(_ text: String, streaming: Bool = false) -> [AnswerBlock] {
        if streaming { return parse(settled(withoutUnfinishedDrawing(text)), streaming: true) }
        return parsed.value(for: text) { parse($0, streaming: false) }
    }

    private static func parse(_ source: String, streaming: Bool) -> [AnswerBlock] {
        var parser = Parser(lines: source.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n"))
        return parser.run(streaming: streaming)
    }

    public static func settled(_ text: String) -> String {
        var kept = text
        while let last = kept.last, last == "*" || last == "_" || last == "`" || last == "~" {
            kept.removeLast()
        }
        if kept.isEmpty { return kept }
        var fenceOpen = false
        var strong = 0
        var code = 0
        for line in kept.components(separatedBy: "\n") {
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                fenceOpen.toggle()
                continue
            }
            if fenceOpen { continue }
            strong += line.components(separatedBy: "**").count - 1
            code += line.filter { $0 == "`" }.count
        }
        if fenceOpen { return kept }
        if code % 2 == 1 { kept += "`" }
        if strong % 2 == 1 { kept += "**" }
        return kept
    }

    static func cells(_ line: String) -> [String] {
        var body = line.trimmingCharacters(in: .whitespaces)
        if body.hasPrefix("|") { body.removeFirst() }
        if body.hasSuffix("|"), !body.hasSuffix("\\|") { body.removeLast() }
        var cells: [String] = []
        var current = ""
        var escaped = false
        for character in body {
            if escaped {
                current.append(character == "|" ? "|" : "\\\(character)")
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "|" {
                cells.append(current.trimmingCharacters(in: .whitespaces))
                current = ""
            } else {
                current.append(character)
            }
        }
        if escaped { current.append("\\") }
        cells.append(current.trimmingCharacters(in: .whitespaces))
        return cells
    }

    static func isDelimiterRow(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("-") else { return false }
        let parts = cells(trimmed)
        return !parts.isEmpty && parts.allSatisfy { part in
            var core = Substring(part)
            if core.hasPrefix(":") { core = core.dropFirst() }
            if core.hasSuffix(":") { core = core.dropLast() }
            return !core.isEmpty && core.allSatisfy { $0 == "-" }
        }
    }

    static func heading(_ line: String) -> (Int, String)? {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        let hashes = trimmed.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(hashes) else { return nil }
        let rest = trimmed.dropFirst(hashes)
        guard rest.isEmpty || rest.first == " " else { return nil }
        var text = rest.trimmingCharacters(in: .whitespaces)
        while text.hasSuffix("#") { text.removeLast() }
        return (hashes, text.trimmingCharacters(in: .whitespaces))
    }

    static func isRule(_ line: String) -> Bool {
        let compact = line.filter { !$0.isWhitespace }
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    static func bullet(_ line: String) -> String? {
        let trimmed = line.drop(while: { $0 == " " || $0 == "\t" })
        guard let marker = trimmed.first, "-*+•".contains(marker) else { return nil }
        let rest = trimmed.dropFirst()
        guard rest.first == " " || rest.first == "\t" else { return nil }
        return rest.trimmingCharacters(in: .whitespaces)
    }

    static func numbered(_ line: String) -> (Int, String)? {
        let trimmed = line.drop(while: { $0 == " " || $0 == "\t" })
        let digits = trimmed.prefix(while: { $0.isASCII && $0.isNumber })
        guard !digits.isEmpty, digits.count <= 9, let number = Int(digits) else { return nil }
        let rest = trimmed.dropFirst(digits.count)
        guard let mark = rest.first, mark == "." || mark == ")" else { return nil }
        let after = rest.dropFirst()
        guard after.first == " " || after.first == "\t" else { return nil }
        return (number, after.trimmingCharacters(in: .whitespaces))
    }

    static func listItem(_ line: String) -> (indent: Int, number: Int?, text: String)? {
        if let text = bullet(line) { return (indent(line), nil, text) }
        if let (number, text) = numbered(line) { return (indent(line), number, text) }
        return nil
    }

    static func indent(_ line: String) -> Int {
        line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
    }

    static func withoutIndent(_ line: String, upTo indent: Int) -> String {
        var rest = Substring(line)
        var left = indent
        while left > 0, let first = rest.first, first == " " || first == "\t" {
            rest.removeFirst()
            left -= first == "\t" ? 4 : 1
        }
        return String(rest)
    }

    static func quote(_ line: String) -> String? {
        let trimmed = line.drop(while: { $0 == " " })
        guard trimmed.first == ">" else { return nil }
        let rest = trimmed.dropFirst()
        return String(rest.first == " " ? rest.dropFirst() : rest)
    }

    private struct Parser {
        let lines: [String]
        var index = 0
        var blocks: [AnswerBlock] = []
        var paragraph: [String] = []

        init(lines: [String]) {
            self.lines = lines
        }

        mutating func run(streaming: Bool) -> [AnswerBlock] {
            while index < lines.count {
                let line = lines[index]
                let trimmed = line.trimmingCharacters(in: .whitespaces)
                if trimmed.isEmpty {
                    flush()
                    index += 1
                } else if trimmed.hasPrefix("```") {
                    flush()
                    fence(opening: trimmed)
                } else if let (level, text) = AnswerMarkdown.heading(line) {
                    flush()
                    blocks.append(.heading(level: level, text: text))
                    index += 1
                } else if AnswerMarkdown.isRule(line) {
                    flush()
                    blocks.append(.rule)
                    index += 1
                } else if trimmed.contains("|"), index + 1 < lines.count, AnswerMarkdown.isDelimiterRow(lines[index + 1]) {
                    flush()
                    table()
                } else if AnswerMarkdown.listItem(line) != nil {
                    flush()
                    list()
                } else if AnswerMarkdown.quote(line) != nil {
                    flush()
                    quoteBlock()
                } else {
                    for piece in AnswerMarkdown.pieces(of: trimmed) {
                        switch piece {
                        case let .words(words):
                            paragraph.append(words)
                        case let .drawing(drawing):
                            flush()
                            blocks.append(.drawing(drawing))
                        }
                    }
                    index += 1
                }
            }
            flush()
            return blocks
        }

        mutating func flush() {
            guard !paragraph.isEmpty else { return }
            blocks.append(.paragraph(paragraph.joined(separator: "\n")))
            paragraph = []
        }

        mutating func fence(opening: String) {
            let language = opening.dropFirst(3).trimmingCharacters(in: .whitespaces)
            let indent = AnswerMarkdown.indent(lines[index])
            index += 1
            var body: [String] = []
            while index < lines.count {
                if lines[index].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    index += 1
                    break
                }
                body.append(AnswerMarkdown.withoutIndent(lines[index], upTo: indent))
                index += 1
            }
            blocks.append(.code(language: language.isEmpty ? nil : language, text: body.joined(separator: "\n")))
        }

        mutating func table() {
            let header = AnswerMarkdown.cells(lines[index])
            index += 2
            var rows: [[String]] = []
            while index < lines.count {
                let line = lines[index]
                guard line.contains("|"), !line.trimmingCharacters(in: .whitespaces).isEmpty else { break }
                var row = AnswerMarkdown.cells(line)
                if row.count < header.count { row += Array(repeating: "", count: header.count - row.count) }
                rows.append(Array(row.prefix(header.count)))
                index += 1
            }
            blocks.append(.table(header: header, rows: rows))
        }

        mutating func list() {
            var items: [AnswerListItem] = []
            var levels: [(indent: Int, number: Int?)] = []
            while let next = nextLineOfTheList(from: index, inside: levels.last?.indent) {
                let line = lines[next]
                guard let found = AnswerMarkdown.listItem(line) else {
                    let last = items.removeLast()
                    items.append(AnswerListItem(last.marker, depth: last.depth, last.text + "\n" + line.trimmingCharacters(in: .whitespaces)))
                    index = next + 1
                    continue
                }
                while levels.count > 1, let last = levels.last, found.indent < last.indent { levels.removeLast() }
                if let last = levels.last, found.indent < last.indent + Self.childIndent {
                    if levels.count == 1, let first = items.first, first.isBullet != (found.number == nil) { break }
                    levels[levels.count - 1].indent = min(last.indent, found.indent)
                } else {
                    levels.append((found.indent, nil))
                }
                let level = levels.count - 1
                levels[level].number = found.number.map { number in levels[level].number.map { $0 + 1 } ?? number }
                items.append(AnswerListItem(levels[level].number.map { .number($0) } ?? .bullet, depth: level, found.text))
                index = next + 1
            }
            blocks.append(.list(items))
        }

        private static let childIndent = 2

        private func nextLineOfTheList(from start: Int, inside indent: Int?) -> Int? {
            var next = start
            while next < lines.count, lines[next].trimmingCharacters(in: .whitespaces).isEmpty { next += 1 }
            guard next < lines.count, !startsItsOwnBlock(at: next) else { return nil }
            if AnswerMarkdown.listItem(lines[next]) != nil { return next }
            guard let indent, AnswerMarkdown.indent(lines[next]) >= indent + Self.childIndent else { return nil }
            return next
        }

        private func startsItsOwnBlock(at line: Int) -> Bool {
            let trimmed = lines[line].trimmingCharacters(in: .whitespaces)
            if case .drawing = AnswerMarkdown.pieces(of: trimmed).first { return true }
            return trimmed.hasPrefix("```") || AnswerMarkdown.isRule(trimmed)
                || (trimmed.contains("|") && line + 1 < lines.count && AnswerMarkdown.isDelimiterRow(lines[line + 1]))
        }

        mutating func quoteBlock() {
            var body: [String] = []
            while index < lines.count, let text = AnswerMarkdown.quote(lines[index]) {
                body.append(text)
                index += 1
            }
            blocks.append(.quote(body.joined(separator: "\n")))
        }
    }
}
