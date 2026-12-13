import Foundation
import NaturalLanguage

enum WordSpan {
    static func around(_ offset: Int, in text: NSString) -> NSRange? {
        guard offset >= 0, offset < text.length else { return nil }
        let paragraph = text.paragraphRange(for: NSRange(location: offset, length: 0))
        let piece = text.substring(with: paragraph)
        guard let index = Self.index(of: offset - paragraph.location, in: piece) else { return nil }
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = piece
        let word = tokenizer.tokenRange(at: index)
        guard !word.isEmpty else { return nil }
        let found = NSRange(word, in: piece)
        return NSRange(location: paragraph.location + found.location, length: found.length)
    }

    private static func index(of offset: Int, in piece: String) -> String.Index? {
        let utf16 = piece.utf16
        guard let position = utf16.index(utf16.startIndex, offsetBy: offset, limitedBy: utf16.endIndex), position < utf16.endIndex else { return nil }
        return position.samePosition(in: piece) ?? piece.rangeOfComposedCharacterSequence(at: position).lowerBound
    }
}
