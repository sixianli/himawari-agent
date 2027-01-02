import Foundation

public struct TimedWords: Sendable, Equatable {
    public struct Word: Sendable, Equatable {
        public let text: String
        public let start: TimeInterval?
        public let end: TimeInterval?

        public init(_ text: String, start: TimeInterval?, end: TimeInterval?) {
            self.text = text
            self.start = start
            self.end = end
        }
    }

    public let words: [Word]

    public init(_ words: [Word]) {
        self.words = words
    }

    public var text: String { words.map(\.text).joined() }

    public func said(after moment: TimeInterval) -> String {
        let kept = words.drop { word in
            guard let start = word.start, let end = word.end else { return false }
            return (start + end) / 2 < moment
        }
        guard kept.count < words.count else { return text }
        let first = CharacterSet.punctuationCharacters.union(.whitespacesAndNewlines)
        return String(kept.map(\.text).joined().unicodeScalars.drop { first.contains($0) })
    }
}
