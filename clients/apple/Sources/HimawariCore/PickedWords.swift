import Foundation

public struct PickedWords: Codable, Sendable, Hashable {
    public let from: Int
    public let until: Int

    public init(from: Int, until: Int) {
        self.from = from
        self.until = until
    }

    public var range: NSRange { NSRange(location: from, length: max(0, until - from)) }

    public static func find(_ range: NSRange, of shown: String, in written: String, body: String? = nil) -> PickedWords? {
        guard range.location >= 0, range.length > 0, NSMaxRange(range) <= (shown as NSString).length else { return nil }
        let pairs = matches(shown: shown, written: written, body: body).filter { NSLocationInRange($0.shown.location, range) }
        guard let first = pairs.first, let last = pairs.last else { return nil }
        let words = NSRange(location: first.written.location, length: NSMaxRange(last.written) - first.written.location)
        let whole = (written as NSString).rangeOfComposedCharacterSequences(for: words)
        return PickedWords(from: whole.location, until: NSMaxRange(whole))
    }

    public func shown(in shown: String, written: String, body: String? = nil) -> NSRange? {
        guard isInside(written) else { return nil }
        let pairs = Self.matches(shown: shown, written: written, body: body).filter { NSLocationInRange($0.written.location, range) }
        guard let first = pairs.first, let last = pairs.last else { return nil }
        return NSRange(location: first.shown.location, length: NSMaxRange(last.shown) - first.shown.location)
    }

    public func line(in written: String) -> String? {
        guard isInside(written) else { return nil }
        let words = NSMutableString(string: (written as NSString).substring(with: range))
        for hidden in Self.unshown(in: written).reversed() {
            let cut = NSIntersectionRange(hidden, range)
            if cut.length > 0 { words.deleteCharacters(in: NSRange(location: cut.location - from, length: cut.length)) }
        }
        let line = (words as String)
            .replacingOccurrences(of: #"[#*_`>~|\[\]]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return line.isEmpty ? nil : String(line.prefix(MessageReply.quotedCharacters))
    }

    private func isInside(_ written: String) -> Bool {
        from >= 0 && until > from && until <= (written as NSString).length
    }

    private typealias Edit = CollectionDifference<Unicode.Scalar>.Change

    private struct Mark {
        let scalar: Unicode.Scalar
        let place: NSRange
    }

    private static let syntax = Set("*_`~#>|[]()\\-–+•.!".unicodeScalars)

    private static func marks(_ text: String, from start: Int = 0, skipping hidden: [NSRange] = []) -> [Mark] {
        var marks: [Mark] = []
        var offset = start
        var next = 0
        for scalar in text.unicodeScalars {
            let place = NSRange(location: offset, length: scalar.value > 0xFFFF ? 2 : 1)
            offset += place.length
            while next < hidden.count, NSMaxRange(hidden[next]) <= place.location { next += 1 }
            if next < hidden.count, NSLocationInRange(place.location, hidden[next]) { continue }
            if scalar.properties.isWhitespace || syntax.contains(scalar) { continue }
            marks.append(Mark(scalar: scalar, place: place))
        }
        return marks
    }

    private static func unshown(in written: String) -> [NSRange] {
        let whole = NSRange(location: 0, length: (written as NSString).length)
        return addresses.matches(in: written, range: whole).map(\.range)
    }

    private static let addresses = try! NSRegularExpression(
        pattern: #"(?<=\])\((?:[^()\n]|\([^()\n]*\))*\)|^[ \t]*```[^\n]*$"#,
        options: .anchorsMatchLines
    )

    private static func matches(shown: String, written: String, body: String?) -> [(shown: NSRange, written: NSRange)] {
        let inside = body.map { (written as NSString).range(of: $0) } ?? NSRange(location: 0, length: (written as NSString).length)
        guard inside.location != NSNotFound else { return [] }
        let read = marks(shown)
        let wrote = marks((written as NSString).substring(with: inside), from: inside.location, skipping: unshown(in: written))
        let difference = read.map(\.scalar).difference(from: wrote.map(\.scalar))
        var added = Set<Int>()
        var removed = Set<Int>()
        for change in difference {
            switch change {
            case let Edit.insert(offset, _, _): added.insert(offset)
            case let Edit.remove(offset, _, _): removed.insert(offset)
            }
        }
        let same = zip(read.indices.filter { !added.contains($0) }, wrote.indices.filter { !removed.contains($0) })
        return same.map { (read[$0].place, wrote[$1].place) }
    }
}
