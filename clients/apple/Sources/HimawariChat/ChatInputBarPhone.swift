#if os(iOS)
import HimawariCore
import HimawariDesign
import SwiftUI

extension ChatInputBar {
    private var metrics: ComposerMetrics {
        ComposerMetrics(textScale: TextScale.ratio(for: dynamicTypeSize))
    }

    private var stacked: Bool { dynamicTypeSize.isAccessibilitySize }
    private var hasLeading: Bool { dictating || openAttach != nil }
    private var hasTrailing: Bool { dictating || voice != nil || buttons.primary != nil }

    private static let shape = RoundedRectangle(cornerRadius: DesignTokens.Chat.inputRadius, style: .continuous)

    var phoneBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let quote {
                ReplyComposerRow(quote: quote, cancel: cancelQuote)
                    .padding(.leading, DesignTokens.Chat.inputTextEdge)
                    .transition(.opacity)
            }
            if !draft.attachments.isEmpty {
                ComposerAttachments(attachments: draft.attachments, side: metrics.tile, tapped: tapBlank) { draft.detach($0) }
                    .transition(.opacity)
            }
            if let talking, talking.showsBar {
                VoiceCallBar(call: talking.call, status: talking.status, step: talking.step, metrics: metrics, stacked: stacked, type: talking.type)
                    .transition(.opacity)
            } else {
                writing.transition(.opacity)
            }
        }
        .background {
            Color.clear
                .contentShape(Self.shape)
                .onTapGesture(perform: tapBlank)
                .accessibilityHidden(true)
        }
        .clipShape(Self.shape)
        .animation(.easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: buttons)
        .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: talking?.showsBar ?? false)
        .glassEffect(.regular, in: Self.shape)
        .keepsKeyboardOnTap()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.composer")
    }

    @ViewBuilder
    private var writing: some View {
        HStack(alignment: .bottom, spacing: 0) {
            if hasLeading, !stacked { leadingButton }
            named(words)
                .padding(.leading, hasLeading && !stacked ? DesignTokens.Chat.inputTextBesideButton : DesignTokens.Chat.inputTextEdge)
                .padding(.trailing, hasTrailing && !stacked ? 0 : DesignTokens.Chat.inputTextEdge)
            if !stacked { trailingButtons }
        }
        if stacked {
            HStack(spacing: 0) {
                if hasLeading { leadingButton }
                Spacer(minLength: 0)
                trailingButtons
            }
        }
    }

    private func tapBlank() {
        if talking?.showsBar == true { return }
        if dictating { finishDictation() } else { focused.wrappedValue = true }
    }

    private func named(_ words: some View) -> some View {
        let layout = stacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
            : AnyLayout(HStackLayout(alignment: .top, spacing: DesignTokens.Chat.listMarkerGap))
        return layout {
            skillTag
            words
        }
    }

    private var words: some View {
        ZStack(alignment: .topLeading) {
            field
                .opacity(dictating ? 0 : 1)
                .allowsHitTesting(!dictating)
                .accessibilityHidden(dictating)
            if dictating, let voice {
                DictationWords(text: draft.text, voice: voice, tallest: metrics.line * DesignTokens.Chat.inputLines, finish: finishDictation)
            }
        }
        .padding(.vertical, DesignTokens.Chat.inputTextInset)
        .frame(minHeight: metrics.row)
    }

    private var leadingButton: some View {
        let discards = buttons.leading == .discard
        return Button { if discards { discardDictation() } else { openAttach?() } } label: {
            Icon(.plus, size: metrics.icon)
                .rotationEffect(.degrees(discards ? 45 : 0))
                .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: discards)
        }
        .buttonStyle(style(.line))
        .accessibilityLabel(Text(L.text(discards ? "chat.dictate.discard" : "attach.add")))
        .accessibilityIdentifier(discards ? "chat.dictate.discard" : "chat.attach")
    }

    private var trailingButtons: some View {
        HStack(spacing: 0) {
            if buttons.microphone, voice != nil {
                button(.microphone, label: "chat.dictate", id: "chat.microphone", look: .line, action: startDictation)
            }
            if buttons.finish {
                button(.check, label: "chat.dictate.stop", id: "chat.dictate.finish", look: .soft, action: finishDictation)
            }
            if buttons.stopBeside {
                button(.playerStop, label: "chat.stop", id: "chat.stopBesideSend", look: .soft) { stop?() }
                    .disabled(stop == nil)
            }
            if buttons.primary != nil {
                Button(action: pressPrimary) { primaryIcon(size: metrics.icon) }
                    .buttonStyle(style(.solid))
                    .disabled(!primaryEnabled)
                    .accessibilityLabel(Text(L.text(primaryLabel)))
                    .accessibilityIdentifier(primaryId)
                    .transition(.opacity)
            }
        }
    }

    private func style(_ look: DotButtonStyle.Look) -> DotButtonStyle {
        DotButtonStyle(look: look, dot: metrics.dot, target: metrics.target)
    }

    private func button(_ icon: IconName, label: String, id: String, look: DotButtonStyle.Look, action: @escaping () -> Void) -> some View {
        Button(action: action) { Icon(icon, size: metrics.icon) }
            .buttonStyle(style(look))
            .accessibilityLabel(Text(L.text(label)))
            .accessibilityIdentifier(id)
            .transition(.opacity)
    }
}
#endif
