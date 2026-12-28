import Foundation

public enum TextSpacing {
    public enum Rule: Equatable, Sendable {
        case tighten
        case gap
        case spaceAsGap
    }

    public struct Spot: Equatable, Sendable {
        public let range: NSRange
        public let rule: Rule

        public init(range: NSRange, rule: Rule) {
            self.range = range
            self.rule = rule
        }
    }

    public static let gapShare: CGFloat = 0.25
    public static let tightenShare: CGFloat = 0.5

    private static let halfBlankAfter: Set<Character> = ["，", "。", "、", "；", "：", "）", "」", "』", "】", "》", "〉"]
    private static let halfBlankBefore: Set<Character> = ["（", "「", "『", "【", "《", "〈"]
    private static let hanging: Set<Character> = ["，", "。", "、", "）", "」", "』", "】", "》", "〉"]
    private static let opening: Set<Character> = halfBlankBefore.union(["“", "‘"])
    private static let closing: Set<Character> = halfBlankAfter.union(["”", "’", "？", "！"])

    private enum Kind {
        case han
        case latin
        case space
        case other(Character)
    }

    private struct Piece {
        let range: NSRange
        let first: Kind
        let last: Kind
    }

    public static func spots(in text: String, code: [NSRange] = []) -> [Spot] {
        let pieces = pieces(of: text, code: code)
        guard pieces.count > 1 else { return [] }
        var spots: [Spot] = []
        for index in 0..<(pieces.count - 1) {
            let piece = pieces[index]
            let next = pieces[index + 1]
            switch (piece.last, next.first) {
            case (.han, .latin), (.latin, .han):
                spots.append(Spot(range: piece.range, rule: .gap))
            case (.space, .latin) where index > 0:
                if case .han = pieces[index - 1].last { spots.append(Spot(range: piece.range, rule: .spaceAsGap)) }
            case (.space, .han) where index > 0:
                if case .latin = pieces[index - 1].last { spots.append(Spot(range: piece.range, rule: .spaceAsGap)) }
            case let (.other(mark), .other(after)):
                let shareBlank = halfBlankAfter.contains(mark) && (closing.contains(after) || opening.contains(after))
                if shareBlank || (opening.contains(mark) && halfBlankBefore.contains(after)) {
                    spots.append(Spot(range: piece.range, rule: .tighten))
                }
            default:
                continue
            }
        }
        return spots
    }

    public static func stretchable(in text: String, line: NSRange, code: [NSRange] = []) -> [NSRange] {
        var points: [NSRange] = []
        var previous: (character: Character, range: NSRange)?
        var offset = line.location
        for character in (text as NSString).substring(with: line) {
            let range = NSRange(location: offset, length: character.utf16.count)
            offset += range.length
            if let previous, !code.contains(where: { NSLocationInRange(previous.range.location, $0) }) {
                let dash = previous.character == "—" && character == "—"
                if !dash, previous.character == " " || isWide(previous.character) || isWide(character) { points.append(previous.range) }
            }
            previous = (character, range)
        }
        return points
    }

    public static func hangsAtLineEnd(_ character: Character) -> Bool {
        hanging.contains(character)
    }

    public static func opens(_ character: Character) -> Bool {
        opening.contains(character)
    }

    private static func pieces(of text: String, code: [NSRange]) -> [Piece] {
        var pieces: [Piece] = []
        var offset = 0
        var codes = code.makeIterator()
        var nextCode = codes.next()
        for character in text {
            let range = NSRange(location: offset, length: character.utf16.count)
            offset += range.length
            while let current = nextCode, range.location >= NSMaxRange(current) { nextCode = codes.next() }
            if let current = nextCode, NSLocationInRange(range.location, current) {
                if range.location == current.location {
                    pieces.append(Piece(range: NSRange(location: NSMaxRange(current) - 1, length: 1), first: .latin, last: .latin))
                }
                continue
            }
            let kind = kind(of: character)
            if character == "%", case .latin? = pieces.last?.last {
                pieces.append(Piece(range: range, first: .other(character), last: .latin))
            } else {
                pieces.append(Piece(range: range, first: kind, last: kind))
            }
        }
        return pieces
    }

    private static func kind(of character: Character) -> Kind {
        if character == " " { return .space }
        if character.isASCII, character.isLetter || character.isNumber { return .latin }
        guard let scalar = character.unicodeScalars.first else { return .other(character) }
        return isHan(scalar) ? .han : .other(character)
    }

    private static func isHan(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3005, 0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x3FFFF: true
        default: false
        }
    }

    private static func isWide(_ character: Character) -> Bool {
        guard let scalar = character.unicodeScalars.first else { return false }
        return isHan(scalar) || (0x3000...0x303F).contains(scalar.value) || (0xFF00...0xFF60).contains(scalar.value)
    }
}
