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

struct AnswerFlow {
    private static let tolerance: CGFloat = 0.01
    private static let kept: CGFloat = 0.05
    private static let tries = 4
    private static let narrowest: CGFloat = 0.6
    private static let blanks: Set<unichar> = [0x09, 0x0A, 0x20, 0x200B, 0x3000]

    private let string: NSAttributedString
    private let text: NSString
    private let boxes: [NSRange]
    private let size: CGFloat
    private let typesetter: CTTypesetter

    init(_ string: NSAttributedString, boxes: [NSRange], font: CTFont) {
        self.string = string
        self.boxes = boxes
        text = string.string as NSString
        size = CTFontGetSize(font)
        typesetter = CTTypesetterCreateWithAttributedString(string)
    }

    func lines(within width: CGFloat, justified: Bool, lastLineAtLeast shortest: CGFloat) -> (string: NSAttributedString, breaks: [NSRange]) {
        let breaks = balanced(within: width, shortest: shortest)
        let set = NSMutableAttributedString(attributedString: string)
        for (index, line) in breaks.enumerated() {
            guard let last = Self.lastVisible(in: line, of: string) else { continue }
            let closes = index == breaks.count - 1 || text.character(at: NSMaxRange(line) - 1) == 0x0A
            let hanging = !closes || edge(of: line, hanging: false) > width + Self.tolerance
            if hanging { set.setKern(closingKern(at: last, hanging: true), at: NSRange(location: last, length: 1)) }
            guard justified, !closes else { continue }
            let left = width - Self.kept - edge(of: line, hanging: true)
            guard left > 0, left <= size * DesignTokens.Chat.answerStretchMost else { continue }
            let shown = NSRange(location: line.location, length: last + 1 - line.location)
            let points = TextSpacing.stretchable(in: string.string, line: shown, code: boxes).filter { $0.length == 1 }
            guard !points.isEmpty, left / CGFloat(points.count) <= size * TextSpacing.gapShare else { continue }
            let share = share(of: left, over: points, in: set.attributedSubstring(from: line), from: line.location, within: width - Self.kept)
            guard share > 0 else { continue }
            for point in points { set.addKern(share, at: point) }
        }
        return (set, breaks)
    }

    private func share(of left: CGFloat, over points: [NSRange], in line: NSAttributedString, from start: Int, within width: CGFloat) -> CGFloat {
        let whole = NSRange(location: 0, length: line.length)
        var share = left / CGFloat(points.count)
        for _ in 0..<Self.tries where share > 0 {
            let stretched = NSMutableAttributedString(attributedString: line)
            for point in points { stretched.addKern(share, at: NSRange(location: point.location - start, length: 1)) }
            let over = Self.width(of: CTLineCreateWithAttributedString(stretched), whole, in: stretched) - width
            if over <= Self.tolerance, over >= -Self.kept { return share }
            share -= over / CGFloat(points.count)
        }
        return 0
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
        guard shortest > 0, whole.count > 1 else { return whole }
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
