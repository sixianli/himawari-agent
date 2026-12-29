import HimawariCore
import HimawariDesign
import SwiftUI

struct MessageOptionsView: View {
    let options: MessageOptions
    let choose: (@MainActor (MessageOptions.Item) async throws -> Void)?
    @State private var sending: String?
    @State private var answered = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        OptionRowsLayout(gap: DesignTokens.Options.gap) {
            if !answered {
                ForEach(options.items) { item in
                    button(item)
                }
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tappable(_ item: MessageOptions.Item) -> Bool { choose != nil && sending == nil && item.isOpen }

    private func button(_ item: MessageOptions.Item) -> some View {
        Button {
            pick(item)
        } label: {
            HStack(spacing: DesignTokens.Options.iconGap) {
                if item.chatDeletion == nil, item.action != nil || item.launch != nil {
                    Icon(.send, size: DesignTokens.Options.icon)
                }
                Text(item.label)
                    .hmType(DesignTokens.TypeScale.option)
                    .multilineTextAlignment(.leading)
            }
            .foregroundStyle(Color.hmText)
        }
        .buttonStyle(DashedOptionStyle())
        .opacity(item.isOpen ? 1 : DesignTokens.Options.staleOpacity)
        .disabled(!tappable(item))
        .accessibilityHint(item.action?.summary ?? item.reason ?? "")
    }

    private func pick(_ item: MessageOptions.Item) {
        guard let choose, tappable(item) else { return }
        sending = item.optionId
        if item.chatDeletion == nil { Haptics.shared.report(.messageSent) }
        if item.launch == nil {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { answered = true }
        }
        Task {
            do {
                try await choose(item)
                if item.launch != nil { sending = nil }
            } catch {
                sending = nil
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.25)) { answered = false }
            }
        }
    }
}

struct DashedOptionStyle: ButtonStyle {
    @Environment(\.colorSchemeContrast) private var contrast

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: DesignTokens.Options.radius, style: .circular)
        let dashes = StrokeStyle(
            lineWidth: DesignTokens.Options.lineWidth,
            dash: [DesignTokens.Options.dash, DesignTokens.Options.dash]
        )
        configuration.label
            .padding(.horizontal, DesignTokens.Options.labelInsetX)
            .padding(.vertical, DesignTokens.Options.labelInsetY)
            .frame(minHeight: DesignTokens.Options.height)
            .background(configuration.isPressed ? Color.hmFill : Color.clear, in: shape)
            .overlay(shape.strokeBorder(contrast == .increased ? Color.hmMuted : Color.hmOptionLine, style: dashes))
            .contentShape(shape)
    }
}

struct OptionRowsLayout: Layout {
    let gap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let placed = place(subviews, in: proposal.width)
        return CGSize(width: placed.frames.map(\.maxX).max() ?? 0, height: placed.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, frame) in zip(subviews, place(subviews, in: bounds.width).frames) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size)
            )
        }
    }

    private func place(_ subviews: Subviews, in width: CGFloat?) -> (frames: [CGRect], height: CGFloat) {
        let room = width ?? .infinity
        let sizes = subviews.map { $0.sizeThatFits(ProposedViewSize(width: room, height: nil)) }
        return OptionRows.place(sizes, in: room, gap: gap)
    }
}

struct ChosenOptionBubble: View {
    let text: String
    var maxWidth: CGFloat = DesignTokens.Size.bubbleMaxWidth
    var sentAt: Date?

    var body: some View {
        VStack(alignment: .trailing, spacing: DesignTokens.Options.chosenCaptionGap) {
            Text(L.text("chat.option.chosen"))
                .hmType(DesignTokens.TypeScale.caption)
                .foregroundStyle(Color.hmMuted)
                .padding(.trailing, DesignTokens.Options.chosenCaptionInset)
            OwnerBubble(text: text, maxWidth: maxWidth, sentAt: sentAt)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
