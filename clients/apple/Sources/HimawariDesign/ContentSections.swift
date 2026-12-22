import HimawariCore
import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

public struct ContentSections<Words: View>: View {
    private enum Look: Hashable {
        case readable
        case raw
    }

    private struct Read: Equatable {
        let text: String
        let json: JSONReading?
    }

    private let title: String?
    private let text: String
    private let fields: [JSONField]
    private let alwaysOffersRaw: Bool
    private let words: Words
    @State private var read: Read?
    @State private var look = Look.readable

    public init(_ title: String?, text: String, fields: [JSONField] = [], alwaysOffersRaw: Bool = false, @ViewBuilder words: () -> Words) {
        self.title = title
        self.text = text
        self.fields = fields
        self.alwaysOffersRaw = alwaysOffersRaw
        self.words = words()
    }

    public var body: some View {
        if let read, read.text == text {
            if let json = read.json {
                if offersBoth(json) { choice }
                if json.isReadable, look == .readable {
                    readable(json)
                } else {
                    raw(json)
                }
            } else {
                Section { words } header: { header(title) }
            }
        } else {
            Section {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .task(id: text) { await open() }
            } header: {
                header(title)
            }
        }
    }

    private func open() async {
        let text = text, fields = fields
        let json = await Task.detached(priority: .userInitiated) { JSONReading.of(text, fields: fields) }.value
        guard !Task.isCancelled else { return }
        read = Read(text: text, json: json)
    }

    private func offersBoth(_ json: JSONReading) -> Bool {
        json.isReadable && (alwaysOffersRaw || json.hidesDetail)
    }

    private var choice: some View {
        Section {
            Picker(ContentText.text("look"), selection: $look) {
                Text(ContentText.text("readable")).tag(Look.readable)
                Text(ContentText.text("raw")).tag(Look.raw)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .accessibilityIdentifier("content.look")
        } header: {
            header(title)
        }
    }

    @ViewBuilder
    private func readable(_ json: JSONReading) -> some View {
        if !json.content.isEmpty {
            Section {
                ForEach(json.content) { JSONRowView(row: $0, open: true) }
            } header: {
                if !offersBoth(json) { header(title) }
            } footer: {
                if json.isCut, json.origin.isEmpty { cutNote }
            }
        }
        if !json.origin.isEmpty {
            Section {
                ForEach(json.origin) { JSONRowView(row: $0, open: true) }
            } header: {
                header(ContentText.text("origin"))
            } footer: {
                if json.isCut { cutNote }
            }
        }
    }

    @ViewBuilder
    private func raw(_ json: JSONReading) -> some View {
        Section {
            JSONBranches(node: json.document, depth: 0)
        } header: {
            if !json.isReadable { header(title) }
        } footer: {
            if json.isCut { cutNote }
        }
        Section {
            CopyAllButton(document: json.document)
        }
    }

    private var cutNote: some View {
        Text(ContentText.text("cut"))
            .foregroundStyle(Color.hmMuted)
    }

    @ViewBuilder
    private func header(_ title: String?) -> some View {
        if let title {
            Text(title)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
        }
    }
}

public extension ContentSections where Words == FoldedText {
    init(_ title: String?, text: String, fields: [JSONField] = [], alwaysOffersRaw: Bool = false) {
        self.init(title, text: text, fields: fields, alwaysOffersRaw: alwaysOffersRaw) {
            FoldedText(text, lines: Int(DesignTokens.Chat.stepOutputLines))
        }
    }
}

public struct ContentPage: View {
    private let title: String
    private let text: String
    private let close: () -> Void

    public init(_ title: String, text: String, close: @escaping () -> Void) {
        self.title = title
        self.text = text
        self.close = close
    }

    public var body: some View {
        GroupedPage {
            ContentSections(nil, text: text, alwaysOffersRaw: true)
        }
        .systemSheet(Text(title), close: close)
    }
}

private struct JSONRowView: View {
    private static let shortLength = 24

    let row: JSONRow
    @State private var isOpen: Bool

    init(row: JSONRow, open: Bool) {
        self.row = row
        _isOpen = State(initialValue: open)
    }

    var body: some View {
        switch row.value {
        case .group(let inner):
            DisclosureGroup(isExpanded: $isOpen) {
                ForEach(inner) { JSONRowView(row: $0, open: false) }
            } label: {
                Text(name)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
            }
        case .link(let url):
            Link(destination: url) {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    labeled {
                        Text(url.absoluteString)
                            .hmType(DesignTokens.TypeScale.secondary)
                            .foregroundStyle(Color.hmText)
                            .lineLimit(2)
                            .truncationMode(.middle)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "arrow.up.right")
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(Color.hmMuted)
                        .accessibilityHidden(true)
                }
            }
        case .moment(let date):
            short(date.formatted(date: .abbreviated, time: .shortened))
        case .flag(let on):
            short(ContentText.text(on ? "yes" : "no"))
        case .text(let text) where text.count <= Self.shortLength && !text.contains(where: \.isNewline):
            short(text)
        case .text(let text):
            labeled { FoldedText(text, lines: Int(DesignTokens.Chat.stepFieldLines)) }
        }
    }

    private var name: String {
        switch row.name {
        case .label(let label): label
        case .item(let number): ContentText.format("item", number)
        }
    }

    private func short(_ value: String) -> some View {
        LabeledContent {
            Text(value)
                .foregroundStyle(Color.hmMuted)
                .textSelection(.enabled)
        } label: {
            Text(name)
                .foregroundStyle(Color.hmText)
        }
    }

    private func labeled(@ViewBuilder _ value: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: DesignTokens.Chat.answerBlockGap / 2) {
            Text(name)
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
            value()
        }
    }
}

private struct JSONBranches: View {
    let node: JSONNode
    let depth: Int

    var body: some View {
        ForEach(Array(node.children.enumerated()), id: \.offset) { index, child in
            JSONBranch(name: child.key ?? String(index), isKey: child.key != nil, node: child.value, depth: depth)
        }
    }
}

private struct JSONBranch: View {
    private static let openDepth = 1

    let name: String
    let isKey: Bool
    let node: JSONNode
    let depth: Int
    @State private var isOpen: Bool

    init(name: String, isKey: Bool, node: JSONNode, depth: Int) {
        self.name = name
        self.isKey = isKey
        self.node = node
        self.depth = depth
        _isOpen = State(initialValue: depth < Self.openDepth)
    }

    var body: some View {
        if node.isBranch, !node.isBlank {
            DisclosureGroup(isExpanded: $isOpen) {
                JSONBranches(node: node, depth: depth + 1)
            } label: {
                mono(key + Text(verbatim: "  ") + Text(ContentText.format("count", node.children.count)).foregroundStyle(Color.hmMuted))
            }
        } else {
            mono(key + Text(verbatim: ": ") + Text(verbatim: node.literal).foregroundStyle(literalColor))
                .textSelection(.enabled)
        }
    }

    private var key: Text {
        Text(verbatim: name).foregroundStyle(isKey ? DesignTokens.Colors.codeType.color : Color.hmMuted)
    }

    private var literalColor: Color {
        switch node {
        case .string: DesignTokens.Colors.codeString.color
        case .number: DesignTokens.Colors.codeNumber.color
        default: DesignTokens.Colors.codeKeyword.color
        }
    }

    private func mono(_ text: Text) -> some View {
        text
            .hmType(DesignTokens.TypeScale.secondary, design: .monospaced)
            .foregroundStyle(Color.hmText)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct CopyAllButton: View {
    let document: JSONNode
    @State private var copied = 0
    @State private var showingCopied = false

    var body: some View {
        Button(ContentText.text(showingCopied ? "copied" : "copy")) {
            Task { await copy() }
        }
        .accessibilityIdentifier("content.copy")
        .task(id: copied) {
            guard copied > 0 else { return }
            try? await Task.sleep(for: .seconds(1.5))
            showingCopied = false
        }
    }

    private func copy() async {
        let document = document
        let text = await Task.detached(priority: .userInitiated) { document.formatted() }.value
        #if canImport(UIKit)
        UIPasteboard.general.string = text
        #elseif canImport(AppKit)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
        Haptics.shared.report(.copied)
        copied += 1
        showingCopied = true
    }
}
