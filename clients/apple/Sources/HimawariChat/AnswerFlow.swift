import CoreText
import Foundation
import HimawariCore
import HimawariDesign

extension NSAttributedString {
    static let coreTextKern = NSAttributedString.Key(kCTKernAttributeName as String)

    func kern(at index: Int) -> CGFloat {
        guard index >= 0, index < length, let kern = attribute(Self.coreTextKern, at: index, effectiveRange: nil) as? NSNumber else { return 0 }
        return CGFloat(kern.doubleValue)
    }
}

extension NSMutableAttributedString {
    func setKern(_ kern: CGFloat, at range: NSRange) {
        if kern == 0 {
            removeAttribute(Self.coreTextKern, range: range)
        } else {
            addAttribute(Self.coreTextKern, value: kern as NSNumber, range: range)
        }
    }

    func addKern(_ kern: CGFloat, at range: NSRange) {
        guard range.length == 1 else { return }
        setKern(self.kern(at: range.location) + kern, at: range)
    }
}

enum AnswerPad {
    static let own = NSAttributedString.Key("himawari.answer.padOwn")
    static let whole = NSAttributedString.Key("himawari.answer.padWhole")

    static func make(_ character: String, width: CGFloat?, font: CTFont, color: CGColor) -> NSAttributedString {
        let advance = character == AnswerLayoutEngine.breakPoint ? 0 : ChatSpacing.advance(of: character, font: font)
        let pad = NSMutableAttributedString(attributedString: AnswerLayoutEngine.attributed(character, font: font, color: color, tracking: 0))
        let range = NSRange(location: 0, length: pad.length)
        pad.addAttributes([own: advance as NSNumber, whole: (width ?? advance) as NSNumber], range: range)
        if let width { pad.setKern(width - advance, at: range) }
        return pad
    }

    static func whole(_ string: NSAttributedString, at index: Int) -> CGFloat? {
        (string.attribute(whole, at: index, effectiveRange: nil) as? NSNumber).map { CGFloat($0.doubleValue) }
    }

    static func shownWidth(_ string: NSAttributedString, at index: Int) -> CGFloat? {
        (string.attribute(own, at: index, effectiveRange: nil) as? NSNumber).map { CGFloat($0.doubleValue) + string.kern(at: index) }
    }

    static func ranges(in string: NSAttributedString) -> [NSRange] {
        var ranges: [NSRange] = []
        string.enumerateAttribute(own, in: NSRange(location: 0, length: string.length)) { value, range, _ in
            guard value != nil else { return }
            if let last = ranges.last, NSMaxRange(last) == range.location {
                ranges[ranges.count - 1] = last.union(range)
            } else {
                ranges.append(range)
            }
        }
        return ranges
    }

    static func removed(from string: NSAttributedString) -> String {
        let pads = ranges(in: string)
        guard !pads.isEmpty else { return string.string }
        let text = NSMutableString(string: string.string)
        for pad in pads.reversed() { text.deleteCharacters(in: pad) }
        return text as String
    }
}

enum AnswerEnding {
    case asItFalls
    case even(characters: CGFloat)
    case company(characters: CGFloat)
}

struct AnswerFlow {
    private static let tolerance: CGFloat = 0.01
    private static let slack: CGFloat = 0.1
    private static let narrowest: CGFloat = 0.6
    private static let blanks: Set<unichar> = [0x09, 0x0A, 0x20, 0x200B, 0x3000]

    private let string: NSAttributedString
    private let text: NSString
    private let size: CGFloat
    private let typesetter: CTTypesetter

    init(_ string: NSAttributedString, font: CTFont) {
        self.string = string
        text = string.string as NSString
        size = CTFontGetSize(font)
        typesetter = CTTypesetterCreateWithAttributedString(string)
    }

    func lines(within width: CGFloat, ending: AnswerEnding) -> (string: NSAttributedString, breaks: [NSRange]) {
        let breaks = breaks(within: width, ending: ending)
        let set = NSMutableAttributedString(attributedString: string)
        for (index, line) in breaks.enumerated() {
            guard let last = Self.lastVisible(in: line, of: string) else { continue }
            let closes = index == breaks.count - 1 || text.character(at: NSMaxRange(line) - 1) == 0x0A
            guard !closes || edge(of: line, hanging: false) > width + Self.tolerance else { continue }
            set.setKern(closingKern(at: last, hanging: true), at: NSRange(location: last, length: 1))
        }
        return (set, breaks)
    }

    private func breaks(within width: CGFloat, ending: AnswerEnding) -> [NSRange] {
        switch ending {
        case .asItFalls: breaks(within: width)
        case let .even(characters): balanced(within: width, shortest: characters * size)
        case let .company(characters): accompanied(within: width, shortest: (characters - Self.slack) * size)
        }
    }

    private func accompanied(within width: CGFloat, shortest: CGFloat) -> [NSRange] {
        let whole = breaks(within: width)
        guard whole.count > 1, let last = whole.last, text.character(at: last.location - 1) != 0x0A, edge(of: last, hanging: true) < shortest else { return whole }
        let before = whole[whole.count - 2]
        var narrower = width
        while narrower > width * Self.narrowest {
            narrower -= size / 2
            let upper = line(from: before.location, within: narrower)
            let lower = NSRange(location: NSMaxRange(upper), length: string.length - NSMaxRange(upper))
            guard lower.length > 0, edge(of: lower, hanging: true) <= width + Self.tolerance else { return whole }
            if edge(of: lower, hanging: true) >= shortest { return whole.dropLast(2) + [upper, lower] }
        }
        return whole
    }

    static func lastVisible(in line: NSRange, of string: NSAttributedString) -> Int? {
        let text = string.string as NSString
        var index = NSMaxRange(line) - 1
        while index >= line.location {
            let unit = text.character(at: index)
            guard blanks.contains(unit) else { return index }
            index -= 1
        }
        return nil
    }

    static func width(of line: CTLine, _ range: NSRange, in string: NSAttributedString) -> CGFloat {
        if let last = lastVisible(in: range, of: string), AnswerPad.whole(string, at: last) != nil {
            return CTLineGetOffsetForStringIndex(line, last + 1, nil)
        }
        return max(0, CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line)))
    }

    private func balanced(within width: CGFloat, shortest: CGFloat) -> [NSRange] {
        let whole = breaks(within: width)
        guard whole.count > 1 else { return whole }
        var tried = whole
        var narrower = width
        while let last = tried.last, edge(of: last, hanging: false) < shortest {
            narrower -= size / 2
            guard narrower > width * Self.narrowest else { return whole }
            tried = breaks(within: narrower)
        }
        return tried
    }

    private func breaks(within width: CGFloat) -> [NSRange] {
        var lines: [NSRange] = []
        var start = 0
        while start < string.length {
            let line = line(from: start, within: width)
            lines.append(line)
            start = NSMaxRange(line)
        }
        return lines
    }

    private func line(from start: Int, within width: CGFloat) -> NSRange {
        let sure = suggested(from: start, within: width)
        let hanging = suggested(from: start, within: width + size * TextSpacing.gapShare * 2)
        if hanging.length > sure.length, edge(of: hanging, hanging: true) <= width + Self.tolerance { return hanging }
        guard let last = Self.lastVisible(in: sure, of: string), AnswerPad.whole(string, at: last) != nil else { return sure }
        let over = edge(of: sure, hanging: true) - width
        guard over > Self.tolerance else { return sure }
        let shorter = suggested(from: start, within: width - over)
        return shorter.length < sure.length ? shorter : sure
    }

    private func suggested(from start: Int, within width: CGFloat) -> NSRange {
        let count = CTTypesetterSuggestLineBreak(typesetter, start, Double(max(width, 1)))
        return NSRange(location: start, length: count > 0 ? count : string.length - start)
    }

    private func edge(of line: NSRange, hanging: Bool) -> CGFloat {
        guard let last = Self.lastVisible(in: line, of: string) else { return 0 }
        let set = CTTypesetterCreateLine(typesetter, CFRange(location: line.location, length: line.length))
        return Self.width(of: set, line, in: string) - string.kern(at: last) + closingKern(at: last, hanging: hanging)
    }

    private func closingKern(at index: Int, hanging: Bool) -> CGFloat {
        if let whole = AnswerPad.whole(string, at: index), let shown = AnswerPad.shownWidth(string, at: index) {
            return whole - (shown - string.kern(at: index))
        }
        guard hanging, let scalar = Unicode.Scalar(text.character(at: index)), TextSpacing.hangsAtLineEnd(Character(scalar)) else { return 0 }
        return -size * TextSpacing.tightenShare
    }
}
