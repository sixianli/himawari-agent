import UIKit

struct TextGrowth {
    let standard: CGSize
    let largest: CGSize

    private static let smallestHeightGrowth: CGFloat = 1.3
    private static let smallestAreaGrowth: CGFloat = 1.5
    private static let smallestBarGrowth: CGFloat = 1.15
    private static let sameLineCount: CGFloat = 1.5
    private static let tallestSingleLineGrowth: CGFloat = 2
    private static let oneLineShare: CGFloat = 0.8
    private static let wrappedShare: CGFloat = 0.75

    var heightGrew: Bool {
        standard.height > 0 && largest.height >= standard.height * Self.smallestHeightGrowth
    }

    var lettersGrew: Bool {
        heightGrew || (standard.height > 0 && standard.width > 0 && Self.area(largest) >= Self.area(standard) * Self.smallestAreaGrowth)
    }

    var grewAsFarAsASystemBarLets: Bool {
        standard.height > 0 && standard.width > 0
            && largest.height >= standard.height * Self.smallestBarGrowth
            && largest.width >= standard.width * Self.smallestBarGrowth
    }

    var showsEveryWord: Bool {
        guard lettersGrew else { return false }
        let height = largest.height / standard.height
        let several = standard.height > Self.tallestCommonLine
        let line = several ? Self.body : Self.nearestLine(to: standard.height)
        let staysOnOneLine = height < (several ? Self.tallestSingleLineGrowth : line.growth * Self.sameLineCount)
        if staysOnOneLine { return largest.width >= standard.width * height * Self.oneLineShare }
        let lines = several ? max((standard.height / line.standard).rounded(), 2) : 1
        let fullLines = several ? (lines - 1) / lines : 1
        return Self.area(largest) >= Self.area(standard) * line.growth * line.growth * Self.wrappedShare * fullLines
    }

    private static func area(_ size: CGSize) -> CGFloat { size.width * size.height }

    private struct Line {
        let standard: CGFloat
        let largest: CGFloat

        var growth: CGFloat { largest / standard }

        init(_ style: UIFont.TextStyle) {
            func height(_ category: UIContentSizeCategory) -> CGFloat {
                UIFont.preferredFont(forTextStyle: style, compatibleWith: UITraitCollection(preferredContentSizeCategory: category)).lineHeight
            }
            standard = height(.large)
            largest = height(.accessibilityExtraExtraExtraLarge)
        }
    }

    private static let body = Line(.body)
    private static let commonLines = [UIFont.TextStyle.caption2, .caption1, .footnote, .subheadline, .callout, .body, .title3, .title2].map(Line.init)
    private static let tallestCommonLine = (commonLines.map(\.standard).max() ?? 0) * 1.1

    private static func nearestLine(to height: CGFloat) -> Line {
        commonLines.min { abs($0.standard - height) < abs($1.standard - height) } ?? body
    }
}

struct LetterGrowth {
    let standard: CGFloat
    let largest: CGFloat

    private static let smallestGrowth: CGFloat = 1.3
    private static let smallestBarGrowth: CGFloat = 1.1

    var grew: Bool { standard > 0 && largest >= standard * Self.smallestGrowth }
    var grewAsFarAsASystemBarLets: Bool { standard > 0 && largest >= standard * Self.smallestBarGrowth }
}

struct SeenWords {
    struct Word: CustomStringConvertible, Sendable {
        let text: String
        let frame: CGRect

        var description: String { "\(text) @(\(Int(frame.minX)),\(Int(frame.minY)),\(Int(frame.width)),\(Int(frame.height)))" }
    }

    let words: [Word]
    let named: [CGRect]
    let statusBar: CGRect

    var unread: [Word] {
        words.filter { word in
            let middle = CGPoint(x: word.frame.midX, y: word.frame.midY)
            return !statusBar.contains(middle) && !named.contains { $0.contains(middle) }
        }
    }

    var everyWordIsReadAloud: Bool { !words.isEmpty && unread.isEmpty }

    private static let roomAroundALine: CGFloat = 2

    static func lines(spelling name: String, in frame: CGRect, among words: [Word]) -> [CGRect]? {
        let lines = words
            .filter { frame.contains(CGPoint(x: $0.frame.midX, y: $0.frame.midY)) }
            .sorted { ($0.frame.midY, $0.frame.minX) < ($1.frame.midY, $1.frame.minX) }
        let wanted = letters(name)
        guard !wanted.isEmpty, letters(lines.map(\.text).joined()) == wanted else { return nil }
        return lines.map { $0.frame.insetBy(dx: -roomAroundALine, dy: -roomAroundALine).intersection(frame) }
    }

    private static func letters(_ text: String) -> String {
        String(text.lowercased().filter { $0.isLetter || $0.isNumber })
    }
}

struct DrawnWords: Equatable {
    let tallest: CGFloat
    let length: CGFloat
    let ellipses: Int
}

struct WordGrowth {
    let standard: DrawnWords
    let largest: DrawnWords

    private static let wholeShare: CGFloat = 0.75

    var showsEveryWord: Bool { showsEveryWord(inSystemBar: false) }

    func showsEveryWord(inSystemBar: Bool) -> Bool {
        let letters = LetterGrowth(standard: standard.tallest, largest: largest.tallest)
        return (letters.grew || (inSystemBar && letters.grewAsFarAsASystemBarLets))
            && cutsNothingShort
            && largest.length >= standard.length * largest.tallest / standard.tallest * Self.wholeShare
    }

    var cutsNothingShort: Bool { largest.ellipses <= standard.ellipses }

    static func proveACut(_ growths: [WordGrowth?]) -> Bool {
        !growths.isEmpty && growths.allSatisfy { $0.map { !$0.cutsNothingShort } ?? false }
    }
}
