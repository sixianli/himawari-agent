#if os(macOS)
import SwiftUI

public struct ListAndDetail<ID: Hashable, Rows: View, Footer: View, Detail: View, Nothing: View>: View {
    private let ids: [ID]
    @Binding private var selection: ID?
    private let rows: Rows
    private let footer: Footer
    private let detail: (ID) -> Detail
    private let nothing: Nothing
    @FocusState private var listFocused: Bool

    public init(
        _ ids: [ID],
        selection: Binding<ID?>,
        @ViewBuilder rows: () -> Rows,
        @ViewBuilder footer: () -> Footer,
        @ViewBuilder detail: @escaping (ID) -> Detail,
        @ViewBuilder nothing: () -> Nothing
    ) {
        self.ids = ids
        _selection = selection
        self.rows = rows()
        self.footer = footer()
        self.detail = detail
        self.nothing = nothing()
    }

    public var body: some View {
        if let shown = ListChoice.shown(selection, in: ids) {
            HStack(spacing: 0) {
                list(shown)
                Divider()
                detail(shown)
                    .id(shown)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(Color.hmBackground)
        } else {
            nothing
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.hmBackground)
        }
    }

    private func list(_ shown: ID) -> some View {
        ScrollViewReader { reader in
            VStack(spacing: 0) {
                SteadyScroll {
                    LazyVStack(alignment: .leading, spacing: DesignTokens.Mac.listRowGap) { rows }
                        .padding(DesignTokens.Mac.listPadding)
                }
                footer
            }
            .environment(\.listChoice, ListChoice(current: AnyHashable(shown)) { id in
                guard let id = id.base as? ID else { return }
                selection = id
                listFocused = true
            })
            .focusable()
            .focused($listFocused)
            .focusEffectDisabled()
            .onKeyPress(keys: [.upArrow, .downArrow]) { press in
                guard let next = ListChoice.neighbour(of: shown, in: ids, down: press.key == .downArrow) else { return .ignored }
                selection = next
                reader.scrollTo(AnyHashable(next))
                return .handled
            }
        }
        .frame(width: DesignTokens.Mac.listWidth)
    }
}

extension ListAndDetail where Footer == EmptyView {
    public init(
        _ ids: [ID],
        selection: Binding<ID?>,
        @ViewBuilder rows: () -> Rows,
        @ViewBuilder detail: @escaping (ID) -> Detail,
        @ViewBuilder nothing: () -> Nothing
    ) {
        self.init(ids, selection: selection, rows: rows, footer: { EmptyView() }, detail: detail, nothing: nothing)
    }
}

public struct ListFooter<Rows: View>: View {
    private let rows: Rows

    public init(@ViewBuilder rows: () -> Rows) {
        self.rows = rows()
    }

    public var body: some View {
        VStack(spacing: 0) {
            Divider()
            VStack(alignment: .leading, spacing: DesignTokens.Mac.listRowGap) { rows }
                .padding(DesignTokens.Mac.listPadding)
        }
    }
}

struct ListChoice {
    let current: AnyHashable
    let choose: (AnyHashable) -> Void

    static func shown<ID: Hashable>(_ selection: ID?, in ids: [ID]) -> ID? {
        selection.flatMap { ids.contains($0) ? $0 : nil } ?? ids.first
    }

    static func neighbour<ID: Hashable>(of id: ID, in ids: [ID], down: Bool) -> ID? {
        guard let at = ids.firstIndex(of: id) else { return nil }
        let next = down ? at + 1 : at - 1
        return ids.indices.contains(next) ? ids[next] : nil
    }
}

extension EnvironmentValues {
    @Entry var listChoice: ListChoice? = nil
}

public struct ListedRow<ID: Hashable, Content: View>: View {
    private let id: ID
    private let holds: ID?
    private let content: Content
    @Environment(\.listChoice) private var choice

    public init(_ id: ID, holding holds: ID? = nil, @ViewBuilder content: () -> Content) {
        self.id = id
        self.holds = holds
        self.content = content()
    }

    public var body: some View {
        let held = [id] + (holds.map { [$0] } ?? [])
        let selected = choice.map { held.map { AnyHashable($0) }.contains($0.current) } ?? false
        Button { choice?.choose(AnyHashable(id)) } label: {
            content
                .padding(.vertical, DesignTokens.Mac.listRowPaddingY)
                .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.rowMinHeight, alignment: .leading)
        }
        .buttonStyle(ListedRowStyle(selected: selected))
        .id(AnyHashable(id))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ListedRowStyle: ButtonStyle {
    let selected: Bool
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, DesignTokens.Size.rowGap)
            .contentShape(Rectangle())
            .background(fill(pressed: configuration.isPressed), in: .rect(cornerRadius: DesignTokens.Mac.hoverRadius, style: .continuous))
            .onHover { hovering = $0 }
    }

    private func fill(pressed: Bool) -> Color {
        if pressed || selected { return .hmFillStrong }
        return hovering ? .hmFill : .clear
    }
}

public struct ListedTitle: View {
    private let title: String
    private let detail: String?
    private let lines: Int

    public init(_ title: String, detail: String? = nil, lines: Int = 2) {
        self.title = title
        self.detail = detail
        self.lines = lines
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
            Text(title)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
                .lineLimit(lines)
                .multilineTextAlignment(.leading)
            if let detail, !detail.isEmpty {
                Text(detail)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(Color.hmMuted)
                    .lineLimit(1)
            }
        }
    }
}

public struct ListedHeader: View {
    private let text: String

    public init(_ text: String) {
        self.text = text
    }

    public var body: some View {
        Text(text)
            .hmType(DesignTokens.TypeScale.groupLabel)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, DesignTokens.Size.rowGap)
            .padding(.top, DesignTokens.Mac.listHeaderTop)
            .padding(.bottom, DesignTokens.Mac.listHeaderBottom)
            .accessibilityAddTraits(.isHeader)
    }
}

public struct DetailPane<Content: View>: View {
    private let title: String
    private let note: String?
    private let content: Content

    public init(_ title: String, note: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.note = note
        self.content = content()
    }

    public var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesignTokens.Mac.detailGap) {
                VStack(alignment: .leading, spacing: DesignTokens.Mac.detailTitleGap) {
                    Text(title)
                        .hmType(DesignTokens.TypeScale.macDetailTitle)
                        .foregroundStyle(Color.hmText)
                        .textSelection(.enabled)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier("detail.title")
                    if let note, !note.isEmpty {
                        Text(note)
                            .hmType(DesignTokens.TypeScale.body)
                            .foregroundStyle(Color.hmMuted)
                            .textSelection(.enabled)
                    }
                }
                content
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: DesignTokens.Mac.detailMaxWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Mac.detailPaddingX)
            .padding(.top, DesignTokens.Mac.detailPaddingTop)
            .padding(.bottom, DesignTokens.Mac.detailPaddingBottom)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Color.hmBackground)
    }
}

public struct DetailRows<Rows: View>: View {
    private let rows: Rows

    public init(@ViewBuilder rows: () -> Rows) {
        self.rows = rows()
    }

    public var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: DesignTokens.Mac.detailKeyGap, verticalSpacing: DesignTokens.Mac.detailRowGap) {
            rows
        }
    }
}

public struct DetailRow: View {
    private let label: String
    private let value: String
    private let link: URL?

    public init(_ label: String, _ value: String, link: URL? = nil) {
        self.label = label
        self.value = value
        self.link = link
    }

    public var body: some View {
        GridRow {
            Text(label)
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmMuted)
                .frame(width: DesignTokens.Mac.detailKeyWidth, alignment: .leading)
            Group {
                if let link {
                    Link(destination: link) { words.contentShape(Rectangle()) }
                } else {
                    words.textSelection(.enabled)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }

    private var words: some View {
        Text(value)
            .hmType(DesignTokens.TypeScale.body)
            .foregroundStyle(Color.hmText)
            .underline(link != nil)
    }
}

public struct DetailSections<Sections: View>: View {
    private let sections: Sections

    public init(@ViewBuilder sections: () -> Sections) {
        self.sections = sections()
    }

    public var body: some View {
        Form { sections }
            .formStyle(.grouped)
            .scrollDisabled(true)
            .scrollContentBackground(.hidden)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, -DesignTokens.Size.pagePaddingX)
    }
}

public struct DetailButtons<Content: View>: View {
    private let content: Content

    public init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Mac.buttonGap) { content }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
            .controlSize(.large)
    }
}
#endif
