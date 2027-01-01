import Foundation

public struct AnswerDrawing: Hashable, Sendable {
    public let caption: String
    public let source: String

    public init(caption: String, source: String) {
        self.caption = caption
        self.source = source
    }

    public func file(in files: [MessageFile]) -> MessageFile? {
        let wanted = Self.steps(source)
        guard !wanted.isEmpty else { return nil }
        let placed = files.filter(\.isDrawable).map { (file: $0, steps: Self.steps(written: $0.path ?? $0.name)) }
        if let exact = placed.first(where: { $0.steps == wanted }) { return exact.file }
        let close = placed.filter { Self.ends($0.steps, with: wanted) || Self.ends(wanted, with: $0.steps) }
        return close.count == 1 ? close[0].file : nil
    }

    static func isLocal(_ source: String) -> Bool {
        guard !source.isEmpty, !source.hasPrefix("//"), !source.hasPrefix("#") else { return false }
        guard let colon = source.firstIndex(of: ":") else { return true }
        let scheme = source[..<colon]
        guard !scheme.contains("/"), scheme.first?.isLetter == true, scheme.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || "+-.".contains($0)) }) else { return true }
        return ["file", "sandbox"].contains(scheme.lowercased())
    }

    private static func steps(_ source: String) -> [String] {
        var path = Substring(source)
        for scheme in ["file:", "sandbox:"] where path.lowercased().hasPrefix(scheme) { path = path.dropFirst(scheme.count) }
        return steps(written: path.removingPercentEncoding ?? String(path))
    }

    private static func steps(written path: String) -> [String] {
        path.split(separator: "/").map(String.init).filter { $0 != "." }
    }

    private static func ends(_ whole: [String], with tail: [String]) -> Bool {
        whole.count >= tail.count && Array(whole.suffix(tail.count)) == tail
    }
}

extension MessageFile {
    public var isDrawable: Bool { playsInWebView || kind == .image }

    public var isVectorPicture: Bool { mediaType.lowercased().hasPrefix("image/svg") }
}

enum LinePiece: Equatable {
    case words(String)
    case drawing(AnswerDrawing)
}

extension AnswerMarkdown {
    static func pieces(of line: String) -> [LinePiece] {
        guard line.contains("![") else { return [.words(line)] }
        var pieces: [LinePiece] = []
        var words = ""
        var rest = Substring(line)
        func closeWords() {
            let kept = words.trimmingCharacters(in: .whitespaces)
            if !kept.isEmpty { pieces.append(.words(kept)) }
            words = ""
        }
        while let first = rest.first {
            if first == "\\" {
                words += rest.prefix(2)
                rest = rest.dropFirst(2)
            } else if first == "`" {
                let fence = rest.prefix { $0 == "`" }
                let after = rest.dropFirst(fence.count)
                let end = after.range(of: fence)?.upperBound ?? after.startIndex
                words += rest[..<end]
                rest = rest[end...]
            } else if rest.hasPrefix("!["), let (drawing, after) = drawing(at: rest) {
                closeWords()
                pieces.append(.drawing(drawing))
                rest = after
            } else {
                words.append(first)
                rest.removeFirst()
            }
        }
        closeWords()
        return pieces.isEmpty ? [.words(line)] : pieces
    }

    static func withoutUnfinishedDrawing(_ text: String) -> String {
        let start = text.lastIndex(of: "\n").map(text.index(after:)) ?? text.startIndex
        guard let mark = text.range(of: "![", options: .backwards, range: start..<text.endIndex) else {
            return text.hasSuffix("!") && text[start...].allSatisfy({ $0 == "!" || $0.isWhitespace }) ? String(text.dropLast()) : text
        }
        let rest = text[mark.upperBound...]
        guard let close = captionEnd(rest) else { return String(text[..<mark.lowerBound]) }
        let after = rest[rest.index(after: close)...]
        guard after.isEmpty || (after.first == "(" && target(after.dropFirst()) == nil) else { return text }
        return String(text[..<mark.lowerBound])
    }

    private static func drawing(at text: Substring) -> (AnswerDrawing, Substring)? {
        let inside = text.dropFirst(2)
        guard let close = captionEnd(inside) else { return nil }
        let after = inside[inside.index(after: close)...]
        guard after.first == "(", let (source, rest) = target(after.dropFirst()), AnswerDrawing.isLocal(source) else { return nil }
        return (AnswerDrawing(caption: String(inside[..<close]).trimmingCharacters(in: .whitespaces), source: source), rest)
    }

    private static func captionEnd(_ text: Substring) -> Substring.Index? {
        var depth = 0
        for index in text.indices {
            switch text[index] {
            case "[": depth += 1
            case "]" where depth == 0: return index
            case "]": depth -= 1
            default: continue
            }
        }
        return nil
    }

    private static func target(_ text: Substring) -> (String, Substring)? {
        let opened = text.drop { $0 == " " }
        if opened.first == "<" {
            guard let close = opened.firstIndex(of: ">"), let end = opened[close...].firstIndex(of: ")") else { return nil }
            return (String(opened[opened.index(after: opened.startIndex)..<close]), opened[opened.index(after: end)...])
        }
        var depth = 0
        for index in opened.indices {
            switch opened[index] {
            case "(": depth += 1
            case ")" where depth == 0: return (withoutTitle(opened[..<index]), opened[opened.index(after: index)...])
            case ")": depth -= 1
            default: continue
            }
        }
        return nil
    }

    private static func withoutTitle(_ target: Substring) -> String {
        let whole = target.trimmingCharacters(in: .whitespaces)
        guard let mark = whole.last, mark == "\"" || mark == "'", let open = whole.dropLast().lastIndex(of: mark), open > whole.startIndex, whole[whole.index(before: open)] == " " else { return whole }
        return whole[..<open].trimmingCharacters(in: .whitespaces)
    }
}

public struct DrawingFit: Equatable, Sendable {
    public private(set) var height: Double
    public let tallest: Double
    public private(set) var isCut = false
    private var last: Measure?
    private var followsItsFrame = false
    private static let tolerance = 1.0
    private static let shortest = 44.0

    private struct Measure: Equatable, Sendable {
        let content: Double
        let frame: Double
    }

    public init(start: Double, tallest: Double) {
        height = start
        self.tallest = tallest
    }

    @discardableResult
    public mutating func measured(content: Double, frame: Double) -> Bool {
        guard content.isFinite, frame > 0, content >= Self.shortest, !followsItsFrame else { return false }
        let previous = last
        last = Measure(content: content, frame: frame)
        if let previous, frame - previous.frame > Self.tolerance, content - previous.content >= frame - previous.frame - Self.tolerance {
            followsItsFrame = true
            return false
        }
        let next = min(content.rounded(.up), tallest)
        isCut = content > tallest + Self.tolerance
        guard abs(next - height) > Self.tolerance else { return false }
        height = next
        return true
    }
}

public struct DrawingSeats: Equatable, Sendable {
    public let limit: Int
    public private(set) var taken: [String] = []

    public init(limit: Int) {
        self.limit = max(1, limit)
    }

    public enum Turn: Equatable, Sendable {
        case free
        case takes(from: String)
        case wait
    }

    public mutating func sit(_ id: String, onScreen: Set<String>, pictured: Set<String>) -> Turn {
        let others = taken.filter { $0 != id }
        guard others.count >= limit else {
            taken = others + [id]
            return .free
        }
        guard let leaves = others.first(where: { !onScreen.contains($0) }) ?? others.first(where: pictured.contains) else { return .wait }
        taken = others.filter { $0 != leaves } + [id]
        return .takes(from: leaves)
    }

    public mutating func leave(_ id: String) {
        taken.removeAll { $0 == id }
    }

    public func away(from onScreen: Set<String>) -> [String] {
        taken.filter { !onScreen.contains($0) }
    }
}

extension AnswerMarkdown {
    public static func namingPictures(_ text: String) -> String {
        guard text.contains("![") else { return text }
        var insideCode = false
        return text.components(separatedBy: "\n").map { line in
            if line.trimmingCharacters(in: .whitespaces).hasPrefix("```") { insideCode.toggle() }
            guard !insideCode else { return line }
            let pieces = pieces(of: line)
            guard pieces.contains(where: { if case .drawing = $0 { true } else { false } }) else { return line }
            return pieces.map { piece in
                switch piece {
                case let .words(words): words
                case let .drawing(drawing): drawing.caption
                }
            }.filter { !$0.isEmpty }.joined(separator: " ")
        }.joined(separator: "\n")
    }
}
