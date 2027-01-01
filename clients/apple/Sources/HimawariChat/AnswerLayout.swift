import CoreText
import Foundation
import HimawariCore
import HimawariDesign
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

struct AnswerStyle: Hashable, Sendable {
    var width: CGFloat
    var bodyScale: CGFloat = 1
    var smallScale: CGFloat = 1
    var captionScale: CGFloat = 1
    var dark = false
    var muted = false
    var displayScale: CGFloat = 2
    var face: ChatFontChoice = .system

    var keyText: String {
        "\(width)|\(bodyScale)|\(smallScale)|\(captionScale)|\(dark)|\(muted)|\(displayScale)|\(face.stored)"
    }
}

struct AnswerPalette: @unchecked Sendable {
    let text: CGColor
    let muted: CGColor
    let link: CGColor
    let fill: CGColor
    let separator: CGColor
    let codeBackground: CGColor
    let dot: CGColor

    init(dark: Bool) {
        func color(_ token: PaletteToken) -> CGColor {
            let value = dark ? token.dark : token.light
            return CGColor(srgbRed: CGFloat(value.red), green: CGFloat(value.green), blue: CGFloat(value.blue), alpha: CGFloat(value.alpha))
        }
        let colors = DesignTokens.Colors.self
        text = color(colors.text)
        muted = color(colors.muted)
        link = color(colors.link)
        fill = color(colors.fill)
        separator = color(colors.separator)
        codeBackground = color(colors.bubbleCode)
        dot = color(colors.streamingDot)
    }
}

final class AnswerLine: @unchecked Sendable {
    let line: CTLine
    let origin: CGPoint
    let range: NSRange
    let width: CGFloat

    init(line: CTLine, origin: CGPoint, range: NSRange, width: CGFloat) {
        self.line = line
        self.origin = origin
        self.range = range
        self.width = width
    }
}

struct AnswerMark: Sendable {
    let rect: CGRect
    let starts: Bool
    let ends: Bool

    var path: CGPath {
        let radius = min(DesignTokens.Chat.answerCodeRadius, rect.height / 2, rect.width / 2)
        let left = starts ? radius : .zero
        let right = ends ? radius : .zero
        let path = CGMutablePath()
        path.move(to: CGPoint(x: rect.minX + left, y: rect.minY))
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.maxY), radius: right)
        path.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY), radius: right)
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.minY), radius: left)
        path.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY), radius: left)
        path.closeSubpath()
        return path
    }
}

struct AnswerLink: Sendable {
    let url: URL
    let text: String
    let rects: [CGRect]
    let underlines: [CGRect]
    private static let reach: CGFloat = 4

    var touchAreas: [CGRect] { rects.map { $0.insetBy(dx: -Self.reach, dy: -Self.reach) } }

    var spoken: String {
        let shown = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard shown.isEmpty || URL(string: shown) == url || shown == url.absoluteString, let host = url.host() else {
            return shown.isEmpty ? url.absoluteString : shown
        }
        let site = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        let words = url.pathComponents.filter { $0 != "/" }
        return ([site] + words).joined(separator: " ")
    }
}

final class AnswerTextBox: @unchecked Sendable {
    let frame: CGRect
    let lines: [AnswerLine]
    let marks: [AnswerMark]
    let links: [AnswerLink]
    let dot: CGRect?
    let spoken: String
    let header: Bool
    let widest: CGFloat
    let string: NSAttributedString
    let lineHeight: CGFloat

    init(frame: CGRect, lines: [AnswerLine], marks: [AnswerMark], links: [AnswerLink], dot: CGRect?, spoken: String, header: Bool, widest: CGFloat, string: NSAttributedString, lineHeight: CGFloat) {
        self.frame = frame
        self.lines = lines
        self.marks = marks
        self.links = links
        self.dot = dot
        self.spoken = spoken
        self.header = header
        self.widest = widest
        self.string = string
        self.lineHeight = lineHeight
    }

    func moved(to origin: CGPoint) -> AnswerTextBox {
        AnswerTextBox(frame: CGRect(origin: origin, size: frame.size), lines: lines, marks: marks, links: links, dot: dot, spoken: spoken, header: header, widest: widest, string: string, lineHeight: lineHeight)
    }
}

final class AnswerCodeBox: @unchecked Sendable {
    let frame: CGRect
    let header: CGFloat
    let language: AnswerTextBox?
    let code: AnswerTextBox
    let contentWidth: CGFloat
    let source: String
    let isJSON: Bool

    init(frame: CGRect, header: CGFloat, language: AnswerTextBox?, code: AnswerTextBox, contentWidth: CGFloat, source: String, isJSON: Bool) {
        self.frame = frame
        self.header = header
        self.language = language
        self.code = code
        self.contentWidth = contentWidth
        self.source = source
        self.isJSON = isJSON
    }
}

struct AnswerTableRow: Sendable {
    let spoken: String
    let header: Bool
    let top: CGFloat
    let height: CGFloat
}

final class AnswerTableBox: @unchecked Sendable {
    let frame: CGRect
    let cells: [AnswerTextBox]
    let separators: [CGFloat]
    let rows: [AnswerTableRow]

    init(frame: CGRect, cells: [AnswerTextBox], separators: [CGFloat], rows: [AnswerTableRow]) {
        self.frame = frame
        self.cells = cells
        self.separators = separators
        self.rows = rows
    }
}

struct AnswerDrawingBox: Sendable {
    let frame: CGRect
    let caption: String
    let file: MessageFile?
}

enum AnswerPiece: @unchecked Sendable {
    case text(AnswerTextBox)
    case bar(CGRect)
    case rule(CGRect)
    case dot(CGRect)
    case code(AnswerCodeBox)
    case table(AnswerTableBox)
    case drawing(AnswerDrawingBox)
}

final class AnswerLayout: @unchecked Sendable {
    private static let counter = NSLock()
    nonisolated(unsafe) private static var made = 0

    let id: Int
    let text: String
    let streaming: Bool
    let style: AnswerStyle
    let drawings: DrawingSlots
    let palette: AnswerPalette
    let size: CGSize
    let pieces: [AnswerPiece]

    init(text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots, palette: AnswerPalette, size: CGSize, pieces: [AnswerPiece]) {
        id = Self.counter.withLock {
            Self.made += 1
            return Self.made
        }
        self.text = text
        self.streaming = streaming
        self.style = style
        self.drawings = drawings
        self.palette = palette
        self.size = size
        self.pieces = pieces
    }
}

private struct AnswerFonts {
    let body: CTFont
    let bold: CTFont
    let small: CTFont
    let smallBold: CTFont
    let code: CTFont
    let caption: CTFont
    let bodyLine: CGFloat
    let codeLine: CGFloat
    let smallLine: CGFloat
    let captionLine: CGFloat

    init(_ style: AnswerStyle, script: ChatScript) {
        let type = DesignTokens.TypeScale.self
        let bodySize = type.answer.size * style.bodyScale
        let smallSize = type.secondary.size * style.smallScale
        let captionSize = type.caption.size * style.captionScale
        body = ChatFont.make(size: bodySize, semibold: false, choice: style.face, script: script)
        bold = ChatFont.make(size: bodySize, semibold: true, choice: style.face, script: script)
        small = ChatFont.make(size: smallSize, semibold: false, script: script)
        smallBold = ChatFont.make(size: smallSize, semibold: true, script: script)
        code = AnswerLayoutEngine.codeFont(beside: body)
        caption = ChatFont.make(size: captionSize, semibold: false, script: script)
        bodyLine = (type.answer.lineHeight ?? bodySize * 1.45) * style.bodyScale
        codeLine = CTFontGetSize(code) * DesignTokens.Chat.answerCodeLine
        smallLine = (type.secondary.lineHeight ?? smallSize * 1.45) * style.smallScale
        captionLine = (type.caption.lineHeight ?? captionSize * 1.4) * style.captionScale
    }
}

private struct AnswerFaces {
    private let chinese: AnswerFonts
    private let japanese: AnswerFonts

    init(_ style: AnswerStyle) {
        chinese = AnswerFonts(style, script: .chinese)
        japanese = AnswerFonts(style, script: .japanese)
    }

    func of(_ source: String) -> AnswerFonts {
        ChatScript.of(source) == .japanese ? japanese : chinese
    }
}

private struct Inline {
    let string: NSAttributedString
    let codes: [NSRange]
    let links: [(NSRange, URL)]
}

enum AnswerLayoutEngine {
    static let unbounded: CGFloat = 10_000_000
    static let thinSpace = "\u{2009}"
    static let heldSpace = "\u{00A0}"
    static let breakPoint = "\u{200B}"

    static func make(_ text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> AnswerLayout {
        let palette = AnswerPalette(dark: style.dark)
        let faces = AnswerFaces(style)
        let plain = faces.of("")
        let chat = DesignTokens.Chat.self
        let width = max(style.width, 1)
        let blocks = drawings.settled(AnswerMarkdown.blocks(text, streaming: streaming))
        let base = style.muted ? palette.muted : palette.text
        var pieces: [AnswerPiece] = []
        var y: CGFloat = 0
        var widest: CGFloat = 0
        var fills = false

        for (index, block) in blocks.enumerated() {
            if index > 0 { y += gap(after: blocks[index - 1], before: block) }
            let dot = streaming && index == blocks.count - 1
            switch block {
            case let .paragraph(source):
                let fonts = faces.of(source)
                let box = textBox(source, at: CGPoint(x: 0, y: y), width: width, font: fonts.body, bold: fonts.bold, color: base, palette: palette, line: fonts.bodyLine, header: false, dot: dot, streaming: streaming, style: style)
                pieces.append(.text(box))
                widest = max(widest, box.widest)
                y = box.frame.maxY
            case let .heading(level, source):
                fills = true
                let type = TypeToken.chatHeading(level: level)
                let font = ChatFont.make(size: type.size * style.bodyScale, semibold: true, choice: style.face, script: ChatScript.of(source))
                let line = (type.lineHeight ?? type.size) * style.bodyScale
                let box = textBox(source, at: CGPoint(x: 0, y: y), width: width, font: font, bold: font, color: base, palette: palette, line: line, header: true, dot: dot, streaming: streaming, style: style)
                pieces.append(.text(box))
                y = box.frame.maxY
            case let .list(items):
                fills = true
                y = list(items, at: y, width: width, faces: faces, color: base, palette: palette, streaming: streaming, style: style, into: &pieces)
            case let .quote(source):
                fills = true
                let fonts = faces.of(source)
                let inset = chat.quoteBar + chat.quoteGap
                let box = textBox(source, at: CGPoint(x: inset, y: y), width: width - inset, font: fonts.body, bold: fonts.bold, color: palette.muted, palette: palette, line: fonts.bodyLine, header: false, dot: false, streaming: streaming, style: style)
                pieces.append(.bar(CGRect(x: 0, y: y, width: chat.quoteBar, height: box.frame.height)))
                pieces.append(.text(box))
                y = box.frame.maxY
            case let .code(language, source):
                fills = true
                let box = codeBox(language: language, source: source, at: y, width: width, fonts: plain, palette: palette, style: style)
                pieces.append(.code(box))
                y = box.frame.maxY
            case let .table(header, rows):
                fills = true
                let box = tableBox(header: header, rows: rows, at: y, width: width, faces: faces, color: base, palette: palette, style: style)
                pieces.append(.table(box))
                y = box.frame.maxY
            case .rule:
                fills = true
                let hairline = 1 / max(style.displayScale, 1)
                pieces.append(.rule(CGRect(x: 0, y: y, width: width, height: hairline)))
                y += hairline
            case let .drawing(drawing):
                fills = true
                let slot = drawings.slots[drawing.source]
                let frame = CGRect(x: 0, y: y, width: width, height: slot?.height ?? 0)
                pieces.append(.drawing(AnswerDrawingBox(frame: frame, caption: drawing.caption, file: slot?.file)))
                y = frame.maxY
            }
        }

        if streaming, !carriesDot(blocks.last) {
            if !blocks.isEmpty { y += chat.answerBlockGap }
            let side = DesignTokens.Size.streamingDot
            pieces.append(.dot(CGRect(x: 0, y: y + (plain.bodyLine - side) / 2, width: side, height: side)))
            widest = max(widest, side)
            y += plain.bodyLine
        }

        let shownWidth = fills ? width : min(width, pixel(widest, style.displayScale))
        return AnswerLayout(text: text, streaming: streaming, style: style, drawings: drawings, palette: palette, size: CGSize(width: shownWidth, height: pixel(y, style.displayScale)), pieces: pieces)
    }

    static func carriesDot(_ block: AnswerBlock?) -> Bool {
        switch block {
        case .paragraph, .heading: true
        default: false
        }
    }

    static func pixel(_ value: CGFloat, _ scale: CGFloat) -> CGFloat {
        let scale = max(scale, 1)
        return (value * scale).rounded(.up) / scale
    }

    static func codeFont(beside font: CTFont) -> CTFont {
        let size = CTFontGetSize(font) * DesignTokens.Chat.answerCodeShare
        #if canImport(UIKit)
        return ChatFont.sharing(UIFont.monospacedSystemFont(ofSize: size, weight: .regular) as CTFont, fallbacksOf: font)
        #else
        return ChatFont.sharing(NSFont.monospacedSystemFont(ofSize: size, weight: .regular) as CTFont, fallbacksOf: font)
        #endif
    }

    static func gap(after previous: AnswerBlock, before next: AnswerBlock) -> CGFloat {
        if case .heading = next { return DesignTokens.Chat.answerHeadingTop }
        if case .heading = previous { return DesignTokens.Chat.answerHeadingBottom }
        return DesignTokens.Chat.answerBlockGap
    }

    static func columns(of items: [AnswerListItem], font: CTFont) -> [CGFloat] {
        let chat = DesignTokens.Chat.self
        return (0...(items.map(\.depth).max() ?? 0)).map { depth in
            items.filter { $0.depth == depth }.reduce(chat.answerItemColumn) { widest, item in
                let sign = ChatSpacing.advance(of: item.sign, font: font)
                return max(widest, item.isBullet ? sign + 2 * chat.answerBulletInset : sign + chat.answerNumberGap)
            }
        }
    }

    private static func list(_ items: [AnswerListItem], at top: CGFloat, width: CGFloat, faces: AnswerFaces, color: CGColor, palette: AnswerPalette, streaming: Bool, style: AnswerStyle, into pieces: inout [AnswerPiece]) -> CGFloat {
        let chat = DesignTokens.Chat.self
        let columns = columns(of: items, font: faces.of("").body)
        var y = top
        for (index, item) in items.enumerated() {
            if index > 0 { y += chat.answerItemGap }
            let fonts = faces.of(item.text)
            let x = columns.prefix(item.depth + 1).reduce(0, +)
            let sign = ChatSpacing.advance(of: item.sign, font: fonts.body)
            let markX = item.isBullet ? x - columns[item.depth] + chat.answerBulletInset : x - chat.answerNumberGap - sign
            let mark = textBox(item.sign, at: CGPoint(x: markX, y: y), width: unbounded, font: fonts.body, bold: fonts.bold, color: color, palette: palette, line: fonts.bodyLine, header: false, dot: false, streaming: streaming, style: style, spoken: "")
            let spokenSign = item.isBullet ? "•" : item.sign
            let body = textBox(item.text, at: CGPoint(x: x, y: y), width: max(width - x, 1), font: fonts.body, bold: fonts.bold, color: color, palette: palette, line: fonts.bodyLine, header: false, dot: false, streaming: streaming, style: style, spokenPrefix: spokenSign + " ")
            pieces.append(.text(mark))
            pieces.append(.text(body))
            y += max(mark.frame.height, body.frame.height)
        }
        return y
    }

    private static func ending(header: Bool, streaming: Bool) -> AnswerEnding {
        if header { return .even(characters: DesignTokens.Chat.answerHeadingLastLine) }
        return streaming ? .asItFalls : .company(characters: DesignTokens.Chat.answerLastLine)
    }

    private static func textBox(_ source: String, at origin: CGPoint, width: CGFloat, font: CTFont, bold: CTFont, color: CGColor, palette: AnswerPalette, line: CGFloat, header: Bool, dot: Bool, streaming: Bool, style: AnswerStyle, spoken: String? = nil, spokenPrefix: String = "") -> AnswerTextBox {
        let chat = DesignTokens.Chat.self
        let parts = inline(source, font: font, bold: bold, color: color, link: palette.link, tracking: DesignTokens.TypeScale.answer.tracking, spaced: true)
        let flowed = AnswerFlow(parts.string, font: font).lines(within: width, ending: ending(header: header, streaming: streaming))
        let set = typeset(flowed.string, breaks: flowed.breaks, lineHeight: line, font: font)
        let codeFont = codeFont(beside: font)
        let markHeight = CTFontGetSize(font) * chat.answerCodeHeight
        let codeMiddle = (CTFontGetAscent(codeFont) - CTFontGetDescent(codeFont)) / 2
        let marks = parts.codes.flatMap { code in
            spans(of: code, in: set.lines, string: flowed.string).map { span in
                let starts = span.range.location == code.location
                let ends = NSMaxRange(span.range) == NSMaxRange(code)
                let from = span.from - (starts ? chat.answerCodePadding : 0)
                let to = span.to + (ends ? chat.answerCodePadding : 0)
                return AnswerMark(rect: CGRect(x: from, y: span.baseline - codeMiddle - markHeight / 2, width: to - from, height: markHeight), starts: starts, ends: ends)
            }
        }
        let underlineOffset = max(1, -CTFontGetUnderlinePosition(font))
        let thickness = max(1 / max(style.displayScale, 1), CTFontGetUnderlineThickness(font))
        let links = parts.links.map { range, url in
            let boxes = spans(of: range, in: set.lines, string: flowed.string).map { span in
                CGRect(x: span.from, y: span.baseline - CTFontGetAscent(font), width: span.to - span.from, height: CTFontGetAscent(font) + CTFontGetDescent(font))
            }
            let underlines = boxes.map { CGRect(x: $0.minX, y: $0.minY + CTFontGetAscent(font) + underlineOffset, width: $0.width, height: thickness) }
            return AnswerLink(url: url, text: (parts.string.string as NSString).substring(with: range), rects: boxes, underlines: underlines)
        }
        var height = set.height
        var widest = set.widest
        var dotRect: CGRect?
        if dot {
            let side = DesignTokens.Size.streamingDot
            let space = CTFontGetSize(font) * 0.28
            if let last = set.lines.last, last.width + space + side <= width {
                dotRect = CGRect(x: last.width + space, y: last.origin.y - side, width: side, height: side)
            } else {
                let baseline = height + (line - CTFontGetAscent(font) - CTFontGetDescent(font)) / 2 + CTFontGetAscent(font)
                dotRect = CGRect(x: 0, y: baseline - side, width: side, height: side)
                height += line
            }
            widest = max(widest, dotRect?.maxX ?? 0)
        }
        return AnswerTextBox(frame: CGRect(x: origin.x, y: origin.y, width: min(width, max(widest, 0)), height: height), lines: set.lines, marks: marks, links: links, dot: dotRect, spoken: spoken ?? (spokenPrefix + AnswerPad.removed(from: parts.string)), header: header, widest: widest, string: flowed.string, lineHeight: set.lineHeight)
    }

    private static func inline(_ source: String, font: CTFont, bold: CTFont, color: CGColor, link: CGColor, tracking: CGFloat, spaced: Bool) -> Inline {
        let parsed = AnswerText.inline(source)
        let result = NSMutableAttributedString()
        var codes: [NSRange] = []
        var boxes: [NSRange] = []
        var links: [(NSRange, URL)] = []
        for run in parsed.runs {
            let piece = String(parsed[run.range].characters)
            let intent = run.inlinePresentationIntent ?? []
            var runFont = intent.contains(.stronglyEmphasized) ? bold : font
            if intent.contains(.emphasized) { runFont = CTFontCreateCopyWithSymbolicTraits(runFont, 0, nil, .traitItalic, .traitItalic) ?? runFont }
            let runColor = run.link == nil ? color : link
            let start = result.length
            if intent.contains(.code) {
                let width = spaced ? DesignTokens.Chat.answerCodeMargin + DesignTokens.Chat.answerCodePadding : nil
                if spaced, let before = result.string.last, !TextSpacing.opens(before) {
                    result.append(AnswerPad.make(breakPoint, width: nil, font: font, color: runColor))
                }
                result.append(AnswerPad.make(spaced ? heldSpace : thinSpace, width: width, font: font, color: runColor))
                let code = NSRange(location: result.length, length: piece.utf16.count)
                result.append(attributed(piece, font: codeFont(beside: font), color: runColor, tracking: 0))
                result.append(AnswerPad.make(thinSpace, width: width, font: font, color: runColor))
                codes.append(code)
                boxes.append(NSRange(location: start, length: result.length - start))
                if let url = run.link { links.append((code, url)) }
            } else {
                result.append(attributed(piece, font: runFont, color: runColor, tracking: tracking))
                if let url = run.link { links.append((NSRange(location: start, length: result.length - start), url)) }
            }
        }
        if spaced {
            for spot in TextSpacing.spots(in: result.string, code: boxes) {
                result.addKern(ChatSpacing.kern(for: spot.rule, font: font), at: spot.range)
            }
        }
        return Inline(string: result, codes: codes, links: links)
    }

    static func attributed(_ text: String, font: CTFont, color: CGColor, tracking: CGFloat) -> NSAttributedString {
        var attributes: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
            NSAttributedString.Key(kCTLanguageAttributeName as String): ChatFont.fullWidthPunctuationTypesetting,
        ]
        if tracking != 0 {
            attributes[NSAttributedString.Key(kCTKernAttributeName as String)] = tracking
        }
        let result = NSMutableAttributedString(string: text, attributes: attributes)
        for piece in ChatFont.settled(text, font: font) {
            result.addAttribute(NSAttributedString.Key(kCTFontAttributeName as String), value: piece.font, range: piece.range)
        }
        return result
    }

    static func typeset(_ string: NSAttributedString, width: CGFloat, lineHeight: CGFloat, font: CTFont) -> (lines: [AnswerLine], height: CGFloat, widest: CGFloat, lineHeight: CGFloat) {
        typeset(string, breaks: lineBreaks(string, width: width), lineHeight: lineHeight, font: font)
    }

    private static func lineBreaks(_ string: NSAttributedString, width: CGFloat) -> [NSRange] {
        guard string.length > 0 else { return [] }
        let typesetter = CTTypesetterCreateWithAttributedString(string)
        var ranges: [NSRange] = []
        var start = 0
        while start < string.length {
            var count = CTTypesetterSuggestLineBreak(typesetter, start, Double(max(width, 1)))
            if count <= 0 { count = string.length - start }
            ranges.append(NSRange(location: start, length: count))
            start += count
        }
        return ranges
    }

    private static func typeset(_ string: NSAttributedString, breaks: [NSRange], lineHeight: CGFloat, font: CTFont) -> (lines: [AnswerLine], height: CGFloat, widest: CGFloat, lineHeight: CGFloat) {
        let ascent = CTFontGetAscent(font)
        let descent = CTFontGetDescent(font)
        let height = max(lineHeight, ascent + descent)
        guard string.length > 0 else { return ([], 0, 0, height) }
        let typesetter = CTTypesetterCreateWithAttributedString(string)
        var lines: [AnswerLine] = []
        var y: CGFloat = 0
        var widest: CGFloat = 0
        for range in breaks {
            let line = CTTypesetterCreateLine(typesetter, CFRange(location: range.location, length: range.length))
            let lineWidth = AnswerFlow.width(of: line, range, in: string)
            let baseline = y + (height - ascent - descent) / 2 + ascent
            lines.append(AnswerLine(line: line, origin: CGPoint(x: 0, y: baseline), range: range, width: lineWidth))
            widest = max(widest, lineWidth)
            y += height
        }
        return (lines, y, widest, height)
    }

    private static func spans(of range: NSRange, in lines: [AnswerLine], string: NSAttributedString) -> [(range: NSRange, from: CGFloat, to: CGFloat, baseline: CGFloat)] {
        lines.compactMap { line in
            guard let last = AnswerFlow.lastVisible(in: line.range, of: string) else { return nil }
            let shared = NSIntersectionRange(range, NSRange(location: line.range.location, length: last + 1 - line.range.location))
            guard shared.length > 0 else { return nil }
            let start = CTLineGetOffsetForStringIndex(line.line, shared.location, nil)
            let end = CTLineGetOffsetForStringIndex(line.line, NSMaxRange(shared), nil) - max(0, string.kern(at: NSMaxRange(shared) - 1))
            guard end > start else { return nil }
            return (shared, line.origin.x + start, line.origin.x + end, line.origin.y)
        }
    }

    private static func codeBox(language named: String?, source written: String, at top: CGFloat, width: CGFloat, fonts: AnswerFonts, palette: AnswerPalette, style: AnswerStyle) -> AnswerCodeBox {
        let chat = DesignTokens.Chat.self
        let pad = chat.codePadding
        let header = DesignTokens.Size.minTapTarget
        let json = JSONCode.of(written)
        let source = json?.text ?? written
        let language = named ?? (json == nil ? nil : "json")
        let label = language.flatMap { name -> AnswerTextBox? in
            let string = attributed(name, font: fonts.caption, color: palette.muted, tracking: 0)
            let set = typeset(string, width: unbounded, lineHeight: fonts.captionLine, font: fonts.caption)
            return AnswerTextBox(frame: CGRect(x: pad, y: (header - set.height) / 2, width: set.widest, height: set.height), lines: set.lines, marks: [], links: [], dot: nil, spoken: name, header: false, widest: set.widest, string: string, lineHeight: set.lineHeight)
        }
        let string = NSMutableAttributedString(attributedString: attributed(source, font: fonts.code, color: palette.text, tracking: 0))
        colorize(string, source: source, language: language, dark: style.dark)
        let set = typeset(string, width: unbounded, lineHeight: fonts.codeLine, font: fonts.code)
        let code = AnswerTextBox(frame: CGRect(x: pad, y: header, width: set.widest, height: set.height), lines: set.lines, marks: [], links: [], dot: nil, spoken: source, header: false, widest: set.widest, string: string, lineHeight: set.lineHeight)
        let contentWidth = max(width, pixel(set.widest + pad * 2, style.displayScale))
        return AnswerCodeBox(frame: CGRect(x: 0, y: top, width: width, height: header + set.height + pad), header: header, language: label, code: code, contentWidth: contentWidth, source: source, isJSON: json != nil)
    }

    private static func colorize(_ string: NSMutableAttributedString, source: String, language: String?, dark: Bool) {
        guard let cached = HighlightCache.shared.cached(HighlightCache.key(source, language, dark)), let highlighted = cached else { return }
        let colored = NSAttributedString(highlighted)
        guard colored.string == source else { return }
        let key = NSAttributedString.Key(kCTForegroundColorAttributeName as String)
        colored.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: colored.length)) { value, range, _ in
            #if canImport(UIKit)
            if let color = value as? UIColor { string.addAttribute(key, value: color.cgColor, range: range) }
            #else
            if let color = value as? NSColor { string.addAttribute(key, value: color.cgColor, range: range) }
            #endif
        }
    }

    private struct TableCell {
        let string: NSAttributedString
        let ranges: [NSRange]
        let words: [TableWord]
        let font: CTFont

        var spoken: String {
            AnswerPad.removed(from: string)
        }
    }

    private static func tableCell(_ source: String, bold: Bool, faces: AnswerFaces, color: CGColor, palette: AnswerPalette) -> TableCell {
        let fonts = faces.of(source)
        let font = bold ? fonts.smallBold : fonts.small
        let string = inline(source, font: font, bold: fonts.smallBold, color: color, link: palette.link, tracking: 0, spaced: false).string
        let line = CTLineCreateWithAttributedString(string)
        var ranges: [NSRange] = []
        var words: [TableWord] = []
        var start = 0
        for word in TableFit.unbroken(segments(of: string.string)) {
            let range = NSRange(location: start, length: word.utf16.count)
            let from = CTLineGetOffsetForStringIndex(line, range.location, nil)
            let to = CTLineGetOffsetForStringIndex(line, NSMaxRange(range), nil)
            ranges.append(range)
            words.append(TableWord(width: abs(to - from), space: TableFit.isSpace(word)))
            start = NSMaxRange(range)
        }
        return TableCell(string: string, ranges: ranges, words: words, font: font)
    }

    private static func segments(of text: String) -> [String] {
        let whole = text as NSString
        guard whole.length > 0,
              let tokenizer = CFStringTokenizerCreate(kCFAllocatorDefault, text as CFString, CFRange(location: 0, length: whole.length), kCFStringTokenizerUnitWordBoundary, nil)
        else { return [] }
        var segments: [String] = []
        var end = 0
        func take(upTo next: Int) {
            guard next > end else { return }
            segments.append(whole.substring(with: NSRange(location: end, length: next - end)))
            end = next
        }
        while !CFStringTokenizerAdvanceToNextToken(tokenizer).isEmpty {
            let token = CFStringTokenizerGetCurrentTokenRange(tokenizer)
            take(upTo: token.location)
            take(upTo: token.location + token.length)
        }
        take(upTo: whole.length)
        return segments
    }

    private static func cellBox(_ cell: TableCell, at origin: CGPoint, width: CGFloat, lineHeight: CGFloat, header: Bool) -> AnswerTextBox {
        let splitsAWord = cell.words.contains { !$0.space && $0.width > width + 0.5 }
        let breaks = splitsAWord ? lineBreaks(cell.string, width: width) : TableFit.lines(cell.words, within: width).map { cell.ranges[$0.lowerBound].union(cell.ranges[$0.upperBound - 1]) }
        let set = typeset(cell.string, breaks: breaks, lineHeight: lineHeight, font: cell.font)
        return AnswerTextBox(frame: CGRect(x: origin.x, y: origin.y, width: set.widest, height: max(set.height, lineHeight)), lines: set.lines, marks: [], links: [], dot: nil, spoken: cell.spoken, header: header, widest: set.widest, string: cell.string, lineHeight: set.lineHeight)
    }

    static func tableShape(header: [String], rows: [[String]], style: AnswerStyle) -> TableShape {
        let faces = AnswerFaces(style)
        let palette = AnswerPalette(dark: style.dark)
        let cells = tableCells(header: header, rows: rows, faces: faces, color: palette.text, palette: palette)
        return tableShape(cells, width: style.width, lineHeight: faces.of("").smallLine)
    }

    private static func tableCells(header: [String], rows: [[String]], faces: AnswerFaces, color: CGColor, palette: AnswerPalette) -> [[TableCell]] {
        let columns = max(header.count, rows.map(\.count).max() ?? 0)
        return ([header] + rows).enumerated().map { index, row in
            (0..<columns).map { column in
                tableCell(column < row.count ? row[column] : "", bold: index == 0, faces: faces, color: index == 0 ? palette.muted : color, palette: palette)
            }
        }
    }

    private static func tableShape(_ cells: [[TableCell]], width: CGFloat, lineHeight: CGFloat) -> TableShape {
        TableFit.shape(cells: cells.map { $0.map(\.words) }, width: width, lineHeight: lineHeight, gap: DesignTokens.Chat.tableColumnGap, labelGap: DesignTokens.Chat.tableLabelGap)
    }

    private static func tableBox(header: [String], rows: [[String]], at top: CGFloat, width: CGFloat, faces: AnswerFaces, color: CGColor, palette: AnswerPalette, style: AnswerStyle) -> AnswerTableBox {
        let cells = tableCells(header: header, rows: rows, faces: faces, color: color, palette: palette)
        let lineHeight = faces.of("").smallLine
        let hairline = 1 / max(style.displayScale, 1)
        switch tableShape(cells, width: width, lineHeight: lineHeight) {
        case let .columns(widths):
            return columnsBox(cells, widths: widths, at: top, width: width, lineHeight: lineHeight, hairline: hairline)
        case let .records(labelWidth):
            let titles = rows.map { tableCell($0.first ?? "", bold: true, faces: faces, color: color, palette: palette) }
            let names = header.map { tableCell($0, bold: false, faces: faces, color: palette.muted, palette: palette) }
            return recordsBox(names: names, titles: titles, rows: Array(cells.dropFirst()), labelWidth: labelWidth, at: top, width: width, lineHeight: lineHeight, hairline: hairline)
        }
    }

    private static func columnsBox(_ cells: [[TableCell]], widths: [CGFloat], at top: CGFloat, width: CGFloat, lineHeight: CGFloat, hairline: CGFloat) -> AnswerTableBox {
        let padding = DesignTokens.Chat.tableRowPadding
        var boxes: [AnswerTextBox] = []
        var separators: [CGFloat] = []
        var rows: [AnswerTableRow] = []
        var y: CGFloat = 0
        for (index, row) in cells.enumerated() {
            if index > 0 {
                separators.append(y)
                y += hairline
            }
            var x: CGFloat = 0
            var height = lineHeight
            for (column, cell) in row.enumerated() {
                let box = cellBox(cell, at: CGPoint(x: x, y: y + padding), width: widths[column], lineHeight: lineHeight, header: index == 0)
                boxes.append(box)
                height = max(height, box.frame.height)
                x += widths[column] + DesignTokens.Chat.tableColumnGap
            }
            rows.append(AnswerTableRow(spoken: row.map(\.spoken).joined(separator: ", "), header: index == 0, top: y, height: height + padding * 2))
            y += height + padding * 2
        }
        return AnswerTableBox(frame: CGRect(x: 0, y: top, width: width, height: y), cells: boxes, separators: separators, rows: rows)
    }

    private static func recordsBox(names: [TableCell], titles: [TableCell], rows records: [[TableCell]], labelWidth: CGFloat?, at top: CGFloat, width: CGFloat, lineHeight: CGFloat, hairline: CGFloat) -> AnswerTableBox {
        let padding = DesignTokens.Chat.tableRecordPadding
        var boxes: [AnswerTextBox] = []
        var separators: [CGFloat] = []
        var rows: [AnswerTableRow] = []
        var y: CGFloat = 0
        func add(_ cell: TableCell, x: CGFloat, width: CGFloat) -> CGFloat {
            let box = cellBox(cell, at: CGPoint(x: x, y: y), width: width, lineHeight: lineHeight, header: false)
            boxes.append(box)
            return box.frame.height
        }
        guard !records.isEmpty else {
            for name in names where !name.words.isEmpty {
                let height = add(name, x: 0, width: width)
                rows.append(AnswerTableRow(spoken: name.spoken, header: true, top: y, height: height))
                y += height
            }
            return AnswerTableBox(frame: CGRect(x: 0, y: top, width: width, height: y), cells: boxes, separators: [], rows: rows)
        }
        for (index, row) in records.enumerated() {
            if index > 0 {
                y += padding
                separators.append(y)
                y += hairline + padding
            }
            let start = y
            var spoken: [String] = []
            if !titles[index].words.isEmpty {
                y += add(titles[index], x: 0, width: width)
                spoken.append(titles[index].spoken)
            }
            for (name, value) in zip(names, row).dropFirst() where !value.words.isEmpty {
                spoken.append(name.words.isEmpty ? value.spoken : "\(name.spoken) \(value.spoken)")
                if let labelWidth {
                    let x = labelWidth + DesignTokens.Chat.tableLabelGap
                    let label = name.words.isEmpty ? 0 : add(name, x: 0, width: labelWidth)
                    y += max(label, add(value, x: x, width: width - x))
                } else {
                    if !name.words.isEmpty { y += add(name, x: 0, width: width) }
                    y += add(value, x: 0, width: width)
                }
            }
            rows.append(AnswerTableRow(spoken: spoken.joined(separator: ", "), header: false, top: start, height: y - start))
        }
        return AnswerTableBox(frame: CGRect(x: 0, y: top, width: width, height: y), cells: boxes, separators: separators, rows: rows)
    }
}

#if DEBUG
public enum AnswerLayoutBench {
    nonisolated(unsafe) public static var streamingLayoutTakes: Duration = .zero

    static func takeAsLongAsASlowerPhone() {
        let (seconds, attoseconds) = streamingLayoutTakes.components
        let wait = Double(seconds) + Double(attoseconds) / 1e18
        if wait > 0 { Thread.sleep(forTimeInterval: wait) }
    }
}
#endif

final class AnswerLayouts: @unchecked Sendable {
    static let shared = AnswerLayouts()

    private let cache = NSCache<NSString, AnswerLayout>()
    private let lock = NSLock()
    private var style: AnswerStyle?
    private var built = 0

    init(limit: Int = 800) {
        cache.countLimit = limit
    }

    var current: AnswerStyle? {
        lock.withLock { style }
    }

    var builtWhileShowing: Int {
        lock.withLock { built }
    }

    @discardableResult
    func use(_ next: AnswerStyle) -> Bool {
        lock.withLock {
            guard style != next else { return false }
            style = next
            return true
        }
    }

    func cached(_ text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> AnswerLayout? {
        cache.object(forKey: Self.key(text, streaming: streaming, style: style, drawings: drawings))
    }

    func layout(_ text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> AnswerLayout {
        if let found = cached(text, streaming: streaming, style: style, drawings: drawings) { return found }
        lock.withLock { built += 1 }
        return build(text, streaming: streaming, style: style, drawings: drawings)
    }

    @discardableResult
    func build(_ text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> AnswerLayout {
        let made = AnswerLayoutEngine.make(text, streaming: streaming, style: style, drawings: drawings)
        cache.setObject(made, forKey: Self.key(text, streaming: streaming, style: style, drawings: drawings))
        return made
    }

    func prepare(_ texts: [String], style given: AnswerStyle? = nil) {
        guard let style = given ?? current else { return }
        for text in texts where cached(text, streaming: false, style: style) == nil {
            build(text, streaming: false, style: style)
        }
    }

    static func key(_ text: String, streaming: Bool, style: AnswerStyle, drawings: DrawingSlots = .none) -> NSString {
        "\(style.keyText)|\(streaming ? 1 : 0)|\(drawings.keyText)|\(text)" as NSString
    }
}
