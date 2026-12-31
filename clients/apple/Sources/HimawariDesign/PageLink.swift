import SwiftUI

public struct PageLink<Destination: View, Label: View>: View {
    private let destination: () -> Destination
    private let label: Label
    private let marksItsEnd: Bool
    #if os(macOS)
    @Environment(\.paneDoors) private var doors
    #endif

    public init(marksItsEnd: Bool = true, @ViewBuilder destination: @escaping () -> Destination, @ViewBuilder label: () -> Label) {
        self.destination = destination
        self.label = label()
        self.marksItsEnd = marksItsEnd
    }

    public var body: some View {
        #if os(macOS)
        if let doors {
            Button { doors.push(AnyView(destination())) } label: {
                HStack(spacing: DesignTokens.Size.rowGap) {
                    label.frame(maxWidth: .infinity, alignment: .leading)
                    if marksItsEnd {
                        Icon(.chevronRight, size: DesignTokens.IconSize.chevron)
                            .foregroundStyle(Color.hmMuted)
                    }
                }
            }
            .rowButton()
        } else {
            NavigationLink(destination: destination) { label }
        }
        #else
        NavigationLink(destination: destination) { label }
        #endif
    }
}

extension View {
    public func pageDestination<Item: Hashable>(item: Binding<Item?>, @ViewBuilder destination: @escaping (Item) -> some View) -> some View {
        #if os(macOS)
        modifier(OpensInPane(item: item, destination: destination))
        #else
        navigationDestination(item: item, destination: destination)
        #endif
    }

    @ViewBuilder
    public func rowButton() -> some View {
        #if os(macOS)
        buttonStyle(RowButtonStyle())
        #else
        self
        #endif
    }
}

#if os(macOS)
private struct OpensInPane<Item: Hashable, Destination: View>: ViewModifier {
    @Binding var item: Item?
    let destination: (Item) -> Destination
    @Environment(\.paneDoors) private var doors

    func body(content: Content) -> some View {
        content.onChange(of: item, initial: true) { _, asked in
            guard let asked, let doors else { return }
            item = nil
            doors.push(AnyView(destination(asked)))
        }
    }
}

private struct RowButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .opacity(enabled ? 1 : 0.5)
            .background {
                RoundedRectangle(cornerRadius: DesignTokens.Mac.hoverRadius, style: .continuous)
                    .fill(configuration.isPressed ? Color.hmFillStrong : hovering && enabled ? Color.hmFill : Color.clear)
                    .padding(-DesignTokens.Mac.listRowPaddingY)
            }
            .onHover { hovering = $0 }
    }
}
#endif
