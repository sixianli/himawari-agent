import HimawariCore
import HimawariDesign
import SwiftUI

struct ModelRefusalSections: View {
    let refusal: RunFailure.Refusal

    var body: some View {
        Section {
            Text(ProcessRowView.refusedText(refusal))
                .hmType(DesignTokens.TypeScale.body)
                .foregroundStyle(Color.hmText)
            if let link = refusal.link {
                Link(L.text("process.refusal.fix"), destination: link)
                    .accessibilityIdentifier("chat.process.fix")
            } else if refusal.reason == .quotaExceeded {
                Text(L.format("process.refusal.topUp", refusal.provider))
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .accessibilityIdentifier("chat.process.topUp")
            }
        } header: {
            title("process.refusal.title")
        }
        if !refusal.detail.isEmpty {
            Section {
                Text(refusal.detail)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmText)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("chat.process.providerWords")
            } header: {
                title("process.refusal.words")
            }
        }
    }

    private func title(_ key: String) -> some View {
        Text(L.text(key))
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
    }
}
