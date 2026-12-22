import HimawariCore
import HimawariDesign
import SwiftUI

struct BubbleQuote: Equatable {
    let targetId: String?
    let fromAgent: Bool
    let line: String

    static func missing() -> BubbleQuote {
        BubbleQuote(targetId: nil, fromAgent: false, line: L.text("chat.reply.missing"))
    }

    var label: String? {
        guard targetId != nil else { return nil }
        return L.text(fromAgent ? "chat.reply.toAgent" : "chat.reply.toOwner")
    }
}

struct ReplyQuoteView: View {
    let quote: BubbleQuote
    let lines: Int
    var onInk = false

    private var ink: Color {
        onInk ? Color.hmOnBubbleOwner : Color.hmMuted
    }

    var body: some View {
        HStack(alignment: .top, spacing: DesignTokens.Chat.replyQuoteGap) {
            Capsule()
                .fill(onInk || quote.targetId == nil ? ink : Color.hmReplyBar)
                .frame(width: DesignTokens.Chat.replyBarWidth)
            VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
                if let label = quote.label {
                    Text(label)
                        .hmType(DesignTokens.TypeScale.caption)
                        .foregroundStyle(ink)
                }
                Text(quote.line)
                    .hmType(DesignTokens.TypeScale.secondary)
                    .foregroundStyle(ink)
                    .lineLimit(lines)
                    .truncationMode(.tail)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}

struct ReplyComposerRow: View {
    let quote: BubbleQuote
    let cancel: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: DesignTokens.Chat.replyQuoteGap) {
            ReplyQuoteView(quote: quote, lines: 1)
                .allowsHitTesting(false)
            Spacer(minLength: 0)
            Button(action: cancel) {
                Icon(.x, size: DesignTokens.Chat.attachRowIcon)
                    .foregroundStyle(Color.hmMuted)
                    .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
            }
            .buttonStyle(.pressable)
            .accessibilityLabel(Text(L.text("chat.reply.cancel")))
        }
        .padding(.top, DesignTokens.Chat.listGap)
    }
}

#if os(macOS)
struct ReplyComposerBar: View {
    let quote: BubbleQuote
    let cancel: () -> Void

    var body: some View {
        ReplyComposerRow(quote: quote, cancel: cancel)
            .padding(.top, DesignTokens.Chat.listMarkerGap - DesignTokens.Chat.listGap)
            .padding(.bottom, DesignTokens.Chat.listMarkerGap)
            .padding(.horizontal, DesignTokens.Size.composerInsetX)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Chat.codeRadius, style: .continuous))
    }
}
#endif
