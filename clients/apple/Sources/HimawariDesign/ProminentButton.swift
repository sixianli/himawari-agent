import SwiftUI

public enum ProminentButtonKind {
    case glass
    case bordered
    case secondary
    case secondaryOn(Color)
}

private extension View {
    func labelOnTextFill() -> some View {
        #if os(macOS)
        self
        #else
        foregroundStyle(Color.hmOnText)
        #endif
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
            buttonStyle(.borderedProminent).tint(Color.hmFill).foregroundStyle(Color.hmText)
        case let .secondaryOn(fill):
            buttonStyle(.borderedProminent).tint(fill).foregroundStyle(Color.hmText)
        }
    }
}
