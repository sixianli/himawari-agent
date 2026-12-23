import SwiftUI

public enum ProminentButtonKind {
    case glass
    case bordered
    case secondary
    case secondaryOn(Color)
}

private struct LabelOnTextFill: ViewModifier {
    @Environment(\.appearsActive) private var windowInFront

    func body(content: Content) -> some View {
        content.foregroundStyle(windowInFront ? Color.hmOnText : Color.hmText)
    }
}

public extension View {
    @ViewBuilder
    func prominentButton(_ kind: ProminentButtonKind = .glass) -> some View {
        switch kind {
        case .glass:
            buttonStyle(.glassProminent).modifier(LabelOnTextFill())
        case .bordered:
            buttonStyle(.borderedProminent).tint(Color.hmText).modifier(LabelOnTextFill())
        case .secondary:
            buttonStyle(.borderedProminent).tint(Color.hmFill).foregroundStyle(Color.hmText)
        case let .secondaryOn(fill):
            buttonStyle(.borderedProminent).tint(fill).foregroundStyle(Color.hmText)
        }
    }
}
