#if os(macOS)
import SwiftUI

public enum PageHeaderPlace: Sendable {
    case window
    case settings
    case pane
}

extension EnvironmentValues {
    @Entry public var pageHeaderPlace = PageHeaderPlace.window
    @Entry var paneDoors: PaneDoors? = nil
}

struct PaneDoors {
    let push: (AnyView) -> Void
    let back: (() -> Void)?
    let close: (() -> Void)?
}

extension View {
    func pageHeader(_ title: String?, note: String? = nil) -> some View {
        modifier(PageHeader(title: title, note: note))
    }

    public func ownPageHeader() -> some View {
        environment(\.pageHeaderPlace, .window)
            .environment(\.paneDoors, nil)
    }
}

private struct PageHeader: ViewModifier {
    let title: String?
    let note: String?
    @Environment(\.pageHeaderPlace) private var place
    @Environment(\.paneDoors) private var doors
    @Environment(\.dismiss) private var dismiss

    func body(content: Content) -> some View {
        switch place {
        case .window:
            if let title {
                content
                    .navigationTitle(title)
                    .navigationSubtitle(note ?? "")
            } else {
                content
            }
        case .settings:
            content
                .safeAreaInset(edge: .top, spacing: 0) {
                    PageHeaderBar(title: title ?? "", note: note, back: { dismiss() }, close: nil)
                }
                .navigationBarBackButtonHidden(true)
        case .pane:
            content
                .safeAreaInset(edge: .top, spacing: 0) {
                    PageHeaderBar(title: title ?? "", note: note, back: doors?.back, close: doors?.close)
                }
        }
    }
}

public struct PageHeaderBar: View {
    private let title: String
    private let note: String?
    private let back: (() -> Void)?
    private let close: (() -> Void)?

    public init(title: String, note: String? = nil, back: (() -> Void)? = nil, close: (() -> Void)? = nil) {
        self.title = title
        self.note = note
        self.back = back
        self.close = close
    }

    public var body: some View {
        HStack(spacing: DesignTokens.Mac.buttonGap) {
            if let back {
                Button(action: back) {
                    Icon(.chevronLeft, size: DesignTokens.IconSize.chevron)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.circle)
                .keyboardShortcut("[", modifiers: .command)
                .help(PageWords.text("back"))
                .accessibilityLabel(PageWords.text("back"))
                .accessibilityIdentifier("page.back")
            }
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .hmType(DesignTokens.TypeScale.navTitle)
                    .foregroundStyle(Color.hmText)
                    .truncationMode(.middle)
                if let note {
                    Text(note)
                        .hmType(DesignTokens.TypeScale.macSmall)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if let close {
                Button(action: close) {
                    Icon(.x, size: DesignTokens.IconSize.chevron)
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.circle)
                .help(PageWords.text("close"))
                .accessibilityLabel(PageWords.text("close"))
                .accessibilityIdentifier("page.close")
            }
        }
        .frame(minHeight: DesignTokens.Mac.settingsBackHeight)
        .padding(.horizontal, DesignTokens.Mac.inspectorPadding)
        .padding(.vertical, DesignTokens.Mac.buttonGap)
        .background(Color.hmBackground)
    }
}

enum PageWords {
    static func text(_ key: String) -> String {
        Bundle.module.localizedString(forKey: "page.\(key)", value: nil, table: nil)
    }
}

public struct PaneStack<Root: View>: View {
    private let close: (() -> Void)?
    private let root: Root
    @State private var pushed: [PushedPage] = []

    public init(close: (() -> Void)? = nil, @ViewBuilder root: () -> Root) {
        self.close = close
        self.root = root()
    }

    public var body: some View {
        Group {
            if let top = pushed.last {
                top.page.id(top.id)
            } else {
                root
            }
        }
        .environment(\.pageHeaderPlace, .pane)
        .environment(\.paneDoors, PaneDoors(
            push: { pushed.append(PushedPage(page: $0)) },
            back: pushed.isEmpty ? nil : { _ = pushed.popLast() },
            close: close
        ))
    }
}

private struct PushedPage: Identifiable {
    let id = UUID()
    let page: AnyView
}
#endif
