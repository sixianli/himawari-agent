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

struct ComposerAttachments: View {
    let attachments: [ChatAttachment]
    let side: CGFloat
    let tapped: () -> Void
    let remove: (String) -> Void

    private static let previewQuality = 0.8
    private static let nameLines = 2
    @Environment(\.displayScale) private var displayScale
    @Environment(\.dynamicTypeSize) private var typeSize

    private var rowWidth: CGFloat? {
        typeSize.isAccessibilitySize ? side * (DesignTokens.Chat.sentTileColumns - 1) : nil
    }

    private var contentWidth: CGFloat {
        let widths = attachments.map { $0.asSent.isPhoto ? side : rowWidth ?? side }.reduce(0, +)
        return widths + CGFloat(attachments.count - 1) * DesignTokens.Chat.inputTileGap + 2 * DesignTokens.Chat.inputTileInset
    }

    var body: some View {
        let pixels = Int(side * displayScale * 2)
        let quality = Self.previewQuality
        ScrollView(.horizontal) {
            HStack(alignment: .top, spacing: DesignTokens.Chat.inputTileGap) {
                ForEach(Array(attachments.enumerated()), id: \.element.id) { index, attachment in
                    let shown = attachment.asSent
                    SentAttachmentTile(attachment: shown, side: side, rowWidth: rowWidth)
                        .lineLimit(Self.nameLines)
                        .truncationMode(.middle)
                        .allowsHitTesting(false)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel(Text(shown.spoken(at: index, of: attachments.count)))
                        .accessibilityIdentifier("chat.composer.attachment")
                        .overlay(alignment: .topTrailing) { removeButton(attachment) }
                }
            }
            .padding(.horizontal, DesignTokens.Chat.inputTileInset)
            .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in max(width, contentWidth) }
            .background {
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture(perform: tapped)
                    .accessibilityHidden(true)
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .padding(.top, DesignTokens.Chat.inputTileInset)
        .environment(\.chatAttachmentImage, { ref in
            guard case let .image(data, _, _)? = attachments.first(where: { $0.id == ref })?.content else { return nil }
            return await Task.detached { ImageDownsampling.jpeg(data, maxPixels: pixels, quality: quality) }.value
        })
        .accessibilityIdentifier("chat.composer.attachments")
    }

    private func removeButton(_ attachment: ChatAttachment) -> some View {
        Button { remove(attachment.id) } label: {
            Icon(.x, size: DesignTokens.Chat.inputTileRemoveIcon)
        }
        .buttonStyle(DotButtonStyle(
            look: .solid,
            dot: DesignTokens.Chat.inputTileRemove,
            target: DesignTokens.Size.minTapTarget,
            inset: DesignTokens.Chat.inputTileRemoveInset,
            alignment: .topTrailing
        ))
        .accessibilityLabel(Text(L.format("attach.remove", attachment.name)))
    }
}

extension ChatAttachment {
    var asSent: SentAttachment {
        switch content {
        case .image: .photo(ShownAttachment(name: name, kind: .image, ref: id))
        case .file: .file(ShownAttachment(name: name, kind: .file))
        case let .place(place): .place(place)
        }
    }
}
#endif
