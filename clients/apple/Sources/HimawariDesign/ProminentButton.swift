import SwiftUI

public enum ProminentButtonKind {
    case glass
    case bordered
    case secondary
    case secondaryOn(Color)
}

private struct ButtonLabelColor: ViewModifier {
    let enabled: Color
    @Environment(\.isEnabled) private var isEnabled

    func body(content: Content) -> some View {
        content.foregroundStyle(isEnabled ? enabled : Color.primary)
    }
}

private extension View {
    func labelOnTextFill() -> some View {
        #if os(macOS)
        self
        #else
        labelColor(.hmOnText)
        #endif
    }

    func filled(_ fill: Color) -> some View {
        #if os(macOS)
        buttonStyle(.bordered)
        #else
        buttonStyle(.borderedProminent).tint(fill).labelColor(.hmText)
        #endif
    }

    func labelColor(_ enabled: Color) -> some View {
        modifier(ButtonLabelColor(enabled: enabled))
    }
}

public extension View {
    @ViewBuilder
    func prominentButton(_ kind: ProminentButtonKind = .glass) -> some View {
        switch kind {
        case .glass:
            buttonStyle(.glassProminent).labelOnTextFill()
        case .bordered:
            buttonStyle(.borderedProminent).tint(Color.hmText).labelOnTextFill()
        case .secondary:
            filled(.hmFill)
        case let .secondaryOn(fill):
            filled(fill)
        }
    }
}
