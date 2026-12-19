import SwiftUI

public enum ProminentButtonKind {
    case glass
    case bordered
    case secondary
    case secondaryOn(Color)
}

public extension View {
    @ViewBuilder
    func prominentButton(_ kind: ProminentButtonKind = .glass) -> some View {
        switch kind {
        case .glass:
            buttonStyle(.glassProminent).foregroundStyle(Color.hmOnText)
        case .bordered:
            buttonStyle(.borderedProminent).tint(Color.hmText).foregroundStyle(Color.hmOnText)
        case .secondary:
            buttonStyle(.borderedProminent).tint(Color.hmFill).foregroundStyle(Color.hmText)
        case let .secondaryOn(fill):
            buttonStyle(.borderedProminent).tint(fill).foregroundStyle(Color.hmText)
        }
    }
}
