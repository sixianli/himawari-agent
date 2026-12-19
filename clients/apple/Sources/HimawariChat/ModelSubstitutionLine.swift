import HimawariCore
import HimawariDesign
import SwiftUI

struct ModelSubstitutionLine: View {
    let substitution: ModelSubstitution
    @Environment(\.chatOpensModels) private var open

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(Self.summary(substitution))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
            if let open {
                Button(L.text("chat.model.change"), action: open)
                    .hmType(DesignTokens.TypeScale.caption)
                    .frame(minHeight: DesignTokens.Size.minTapTarget)
                    .accessibilityIdentifier("chat.model.change")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.model.substituted")
    }

    static func summary(_ substitution: ModelSubstitution) -> String {
        L.format(
            "chat.model.substituted",
            substitution.chosenModelName,
            substitution.provider,
            reason(substitution.refusal),
            substitution.modelName
        )
    }

    static func reason(_ refusal: ModelRefusal) -> String {
        switch refusal {
        case .keyRejected: L.text("chat.model.reason.keyRejected")
        case .quotaExceeded: L.text("chat.model.reason.quotaExceeded")
        case .refused: L.text("chat.model.reason.refused")
        case .gone: L.text("chat.model.reason.gone")
        }
    }
}
