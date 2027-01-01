import CoreText
import HimawariCore
import HimawariDesign
import SwiftUI

struct AnswerText: View {
    let text: String
    var streaming = false
    var muted = false
    var copyCode: (String) -> Void = { _ in }
    var drawings: [String: MessageFile] = [:]
    var openFile: (MessageFile) -> Void = { _ in }

    @Environment(\.chatFilePreview) private var copyFile
    @State private var width: CGFloat = 0
    @ChatFace private var face
    private static let voice = DesignTokens.TypeScale.answer

    private var script: ChatScript {
        ChatScript.of(text)
    }

    var body: some View {
        let slots = DrawingSlots.make(for: text, streaming: streaming, files: drawings, width: width)
        let blocks = slots.settled(AnswerMarkdown.blocks(text, streaming: streaming))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                view(for: block, slots: slots, trailingDot: streaming && index == blocks.count - 1)
                    .padding(.top, index == 0 ? 0 : AnswerLayoutEngine.gap(after: blocks[index - 1], before: block))
            }
            if streaming, blocks.isEmpty || !Self.carriesDot(blocks.last) {
                StreamingDot.text
                    .padding(.top, blocks.isEmpty ? 0 : DesignTokens.Chat.answerBlockGap)
            }
        }
        .foregroundStyle(muted ? Color.hmMuted : Color.hmText)
        .tint(Color.hmLink)
        .frame(maxWidth: Self.fillsWidth(blocks) ? .infinity : nil, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .inlineCodeBackgrounds(text.contains("`"))
        #if os(macOS)
        .textSelection(.enabled)
        #endif
    }

    static func fillsWidth(_ blocks: [AnswerBlock]) -> Bool {
        blocks.contains { block in
            if case .paragraph = block { return false }
            return true
        }
    }

    private static func carriesDot(_ block: AnswerBlock?) -> Bool {
        switch block {
        case .paragraph, .heading: true
        default: false
        }
    }

    private nonisolated static let inlineMemo = TextMemo<AttributedString>(limit: 2000)

    nonisolated static func prepare(_ texts: [String]) async {
        guard !texts.isEmpty else { return }
        await Task.detached(priority: .userInitiated) {
            for text in texts {
                for source in inlineSources(of: AnswerMarkdown.blocks(text)) {
                    _ = inline(source)
                }
            }
            AnswerLayouts.shared.prepare(texts)
        }.value
    }

    nonisolated static func inlineSources(of blocks: [AnswerBlock]) -> [String] {
        blocks.flatMap { block -> [String] in
            switch block {
            case let .paragraph(source), let .heading(_, source), let .quote(source): [source]
            case let .list(items): items.map(\.text)
            case let .table(header, rows): header + rows.flatMap { $0 }
            case let .drawing(drawing): [drawing.caption]
            case .code, .rule: []
            }
        }
    }

    nonisolated static func inline(_ source: String) -> AttributedString {
        inlineMemo.value(for: source, make: parseInline)
    }

    private nonisolated static func parseInline(_ source: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
        let parsed = (try? AttributedString(markdown: source, options: options)) ?? AttributedString(source)
        var linked = AnswerLinks.linkingBareURLs(parsed)
        for run in linked.runs where run.link != nil {
            linked[run.range].underlineStyle = .single
        }
        return linked
    }

    private static let styledMemo = TextMemo<Text>(limit: 2000)

    static func styled(_ source: String, font: CTFont, spaced: Bool = true) -> Text {
        styledMemo.value(for: "\(ChatSpacing.key(of: font))|\(spaced)|\(source)") { _ in makeStyled(source, font: font, spaced: spaced) }
    }

    private static func makeStyled(_ source: String, font: CTFont, spaced: Bool) -> Text {
        let codeFont = Font(AnswerLayoutEngine.codeFont(beside: font))
        let pieces = padded(source, font: font, spaced: spaced)
        return pieces.runs.reduce(Text(verbatim: "")) { text, run in
            let piece = Text(AttributedString(pieces[run.range]))
            guard run.inlinePresentationIntent?.contains(.code) == true else { return Text("\(text)\(piece)") }
            return Text("\(text)\(piece.font(codeFont).customAttribute(InlineCodeMark()))")
        }
    }

    private static func padded(_ source: String, font: CTFont, spaced: Bool) -> AttributedString {
        let parsed = inline(source)
        var words = AttributedString()
        var boxes: [NSRange] = []
        var length = 0
        for run in parsed.runs {
            let piece = AttributedString(parsed[run.range])
            let code = run.inlinePresentationIntent?.contains(.code) == true
            let start = length
            if code { words.append(pad(font: font, spaced: spaced)) }
            words.append(piece)
            if code { words.append(pad(font: font, spaced: spaced)) }
            length += String(piece.characters).utf16.count + (code ? 2 * AnswerLayoutEngine.thinSpace.utf16.count : 0)
            if code { boxes.append(NSRange(location: start, length: length - start)) }
        }
        if spaced { ChatSpacing.space(&words, code: boxes, font: font) }
        return words
    }

    private static func pad(font: CTFont, spaced: Bool) -> AttributedString {
        var pad = AttributedString(AnswerLayoutEngine.thinSpace)
        if spaced {
            let width = DesignTokens.Chat.answerCodeMargin + DesignTokens.Chat.answerCodePadding
            pad[AttributeScopes.SwiftUIAttributes.KerningAttribute.self] = width - ChatSpacing.advance(of: AnswerLayoutEngine.thinSpace, font: font)
        }
        return pad
    }

    private func words(_ source: String, _ token: TypeToken = AnswerText.voice, semibold: Bool = false) -> Text {
        Self.styled(source, font: face.font(token, semibold: semibold, script: script))
    }

    private func line(_ body: Text, dot: Bool) -> Text {
        dot ? Text("\(body) \(StreamingDot.text)") : body
    }

    @ViewBuilder
    private func view(for block: AnswerBlock, slots: DrawingSlots, trailingDot: Bool) -> some View {
        switch block {
        case let .paragraph(source):
            line(words(source), dot: trailingDot)
                .chatType(Self.voice, script: script)
        case let .heading(level, source):
            let token = TypeToken.chatHeading(level: level)
            line(words(source, token, semibold: true), dot: trailingDot)
                .chatType(token, semibold: true, script: script)
                .accessibilityAddTraits(.isHeader)
        case let .list(items):
            list(items)
        case let .quote(source):
            HStack(alignment: .top, spacing: DesignTokens.Chat.quoteGap) {
                Capsule()
                    .fill(Color.hmSeparator)
                    .frame(width: DesignTokens.Chat.quoteBar)
                words(source)
                    .chatType(Self.voice, script: script)
                    .foregroundStyle(Color.hmMuted)
            }
            .fixedSize(horizontal: false, vertical: true)
        case let .code(language, source):
            AnswerCodeBlock(language: language, code: source, copy: copyCode)
        case let .table(header, rows):
            AnswerTable(header: header, rows: rows)
        case .rule:
            Divider()
                .overlay(Color.hmSeparator)
        case let .drawing(drawing):
            DrawingBlock(caption: drawing.caption, file: slots.slots[drawing.source]?.file, copy: copyFile, open: openFile)
                .frame(height: slots.slots[drawing.source]?.height)
        }
    }

    private func list(_ items: [AnswerListItem]) -> some View {
        let columns = AnswerLayoutEngine.columns(of: items, font: face.font(Self.voice, script: script))
        return VStack(alignment: .leading, spacing: DesignTokens.Chat.answerItemGap) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    Text(verbatim: item.sign)
                        .chatType(Self.voice, script: script)
                        .fixedSize()
                        .padding(item.isBullet ? .leading : .trailing, item.isBullet ? DesignTokens.Chat.answerBulletInset : DesignTokens.Chat.answerNumberGap)
                        .frame(width: columns[item.depth], alignment: item.isBullet ? .leading : .trailing)
                    words(item.text)
                        .chatType(Self.voice, script: script)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.leading, columns.prefix(item.depth).reduce(0, +))
            }
        }
    }
}

struct AnswerTable: View {
    let header: [String]
    let rows: [[String]]
    @Environment(\.dynamicTypeSize) private var dynamicType
    @State private var width: CGFloat?
    @ChatFace private var face

    private static let rounding: CGFloat = 1

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Color.clear
                .frame(height: .zero)
                .frame(maxWidth: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            if let width {
                switch shape(within: width) {
                case let .columns(widths):
                    ViewThatFits(in: .horizontal) {
                        columnsAsTheSystemMeasuresThem
                        columns(widths)
                    }
                case let .records(labelWidth): records(labelWidth)
                }
            }
        }
        .frame(minWidth: .zero, maxWidth: .infinity, alignment: .leading)
    }

    private func shape(within width: CGFloat) -> TableShape {
        let room = max(width - Self.rounding * CGFloat(header.count), 1)
        let style = AnswerStyle(width: room, smallScale: TextScale.ratio(for: dynamicType, style: DesignTokens.TypeScale.secondary.textStyle))
        return AnswerLayoutEngine.tableShape(header: header, rows: rows, style: style)
    }

    private var columnsAsTheSystemMeasuresThem: some View {
        Grid(alignment: .topLeading, horizontalSpacing: DesignTokens.Chat.tableColumnGap, verticalSpacing: 0) {
            gridRow(header)
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmMuted)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                Divider().overlay(Color.hmSeparator)
                    .gridCellUnsizedAxes(.horizontal)
                gridRow(cells)
            }
        }
    }

    private func gridRow(_ cells: [String]) -> some View {
        GridRow {
            ForEach(Array(cells.prefix(header.count).enumerated()), id: \.offset) { index, cell in
                text(cell)
                    .frame(maxWidth: index == header.count - 1 ? .infinity : nil, alignment: .leading)
                    .padding(.vertical, DesignTokens.Chat.tableRowPadding)
            }
        }
    }

    private func columns(_ widths: [CGFloat]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            row(header, widths)
                .fontWeight(.semibold)
                .foregroundStyle(Color.hmMuted)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, cells in
                Divider().overlay(Color.hmSeparator)
                row(cells, widths)
            }
        }
    }

    private func row(_ cells: [String], _ widths: [CGFloat]) -> some View {
        HStack(alignment: .top, spacing: DesignTokens.Chat.tableColumnGap) {
            ForEach(Array(zip(cells, widths).enumerated()), id: \.offset) { _, cell in
                text(cell.0)
                    .frame(width: cell.1 + Self.rounding, alignment: .leading)
            }
        }
        .padding(.vertical, DesignTokens.Chat.tableRowPadding)
    }

    private func records(_ labelWidth: CGFloat?) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.tableRecordPadding) {
            if rows.isEmpty {
                ForEach(Array(header.enumerated()), id: \.offset) { _, name in label(name) }
            }
            ForEach(Array(rows.enumerated()), id: \.offset) { index, cells in
                if index > 0 { Divider().overlay(Color.hmSeparator) }
                VStack(alignment: .leading, spacing: 0) {
                    if let title = cells.first, !title.isEmpty { text(title).fontWeight(.semibold) }
                    ForEach(Array(zip(header, cells).enumerated().dropFirst()), id: \.offset) { _, pair in
                        if !pair.1.isEmpty { value(pair.1, named: pair.0, labelWidth) }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func value(_ source: String, named name: String, _ labelWidth: CGFloat?) -> some View {
        if let labelWidth {
            HStack(alignment: .top, spacing: DesignTokens.Chat.tableLabelGap) {
                label(name).frame(width: labelWidth + Self.rounding, alignment: .leading)
                text(source)
            }
        } else {
            if !name.isEmpty { label(name) }
            text(source)
        }
    }

    private func label(_ name: String) -> some View {
        text(name)
            .foregroundStyle(Color.hmMuted)
    }

    private func text(_ source: String) -> some View {
        AnswerText.styled(source, font: face.font(DesignTokens.TypeScale.secondary), spaced: false)
            .hmType(DesignTokens.TypeScale.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct InlineCodeMark: TextAttribute {}

extension View {
    @ViewBuilder
    func inlineCodeBackgrounds(_ present: Bool) -> some View {
        if present {
            textRenderer(InlineCodeRenderer())
        } else {
            self
        }
    }
}

struct InlineCodeRenderer: TextRenderer {
    func draw(layout: Text.Layout, in context: inout GraphicsContext) {
        for line in layout {
            for run in line where run[InlineCodeMark.self] != nil {
                let bounds = run.typographicBounds.rect.insetBy(dx: -DesignTokens.Chat.answerCodePadding, dy: 0)
                context.fill(
                    Path(roundedRect: bounds, cornerRadius: DesignTokens.Chat.answerCodeRadius, style: .continuous),
                    with: .color(Color.hmFill)
                )
            }
            for run in line {
                context.draw(run)
            }
        }
    }
}

enum StreamingDot {
    static var text: Text {
        Text(Image(size: CGSize(width: DesignTokens.Size.streamingDot, height: DesignTokens.Size.streamingDot)) { context in
            context.fill(Path(ellipseIn: CGRect(x: 0, y: 0, width: DesignTokens.Size.streamingDot, height: DesignTokens.Size.streamingDot)), with: .color(DesignTokens.Colors.streamingDot.color))
        })
    }
}

public struct FileMarkdownBody: View {
    let text: String

    public init(text: String) {
        self.text = text
    }

    public var body: some View {
        AnswerText(text: text)
    }
}
