import SwiftUI

public enum ProminentButtonKind {
    case glass
    case bordered
    case surface
}

public extension View {
    @ViewBuilder
    func prominentButton(_ kind: ProminentButtonKind = .glass) -> some View {
        switch kind {
        case .glass:
            buttonStyle(.glassProminent).foregroundStyle(Color.hmOnText)
        case .bordered:
            buttonStyle(.borderedProminent).foregroundStyle(Color.hmOnText)
        case .surface:
            buttonStyle(.borderedProminent).tint(Color.hmSurface).foregroundStyle(Color.hmText)
        }
    }
}
