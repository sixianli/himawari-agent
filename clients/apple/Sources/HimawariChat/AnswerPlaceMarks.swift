import HimawariCore
import HimawariDesign
import SwiftUI

struct AnsweredBelowLine: View {
    let follow: () -> Void

    var body: some View {
        Button(action: follow) {
            HStack(spacing: DesignTokens.ProcessRow.gap) {
                Text(L.text("chat.answeredBelow"))
                    .hmType(ProcessRowText.type)
                Icon(.chevronDown, size: DesignTokens.IconSize.chevron)
            }
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, DesignTokens.Chat.bubblePaddingX)
            .frame(maxWidth: .infinity, minHeight: DesignTokens.Size.minTapTarget, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(L.text("chat.answeredBelow")))
        .accessibilityHint(Text(L.text("chat.answeredBelow.hint")))
        .accessibilityIdentifier("chat.answeredBelow")
    }
}

struct AnswerReadyButton: View {
    let question: String
    let above: Bool
    let jump: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        Button(action: jump) {
            HStack(spacing: DesignTokens.ProcessRow.gap) {
                Text(verbatim: L.format("chat.answerReady", question))
                    .hmType(DesignTokens.TypeScale.caption)
                    .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                    .truncationMode(.middle)
                Icon(.chevronDown, size: DesignTokens.IconSize.chevron)
                    .rotationEffect(.degrees(above ? 180 : 0))
            }
            .foregroundStyle(Color.hmText)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityLabel(Text(verbatim: L.format("chat.answerReady", question)))
        .accessibilityHint(Text(L.text(above ? "chat.answerReady.above" : "chat.answerReady.below")))
        .accessibilityIdentifier("chat.answerReady")
    }
}
