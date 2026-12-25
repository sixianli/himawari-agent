#if os(macOS)
import AppKit
import HimawariDesign
import SwiftUI

extension ChatInputBar {
    private static let shape = RoundedRectangle(cornerRadius: DesignTokens.Mac.composerRadius, style: .continuous)

    var macBody: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let quote {
                ReplyComposerRow(quote: quote, cancel: cancelQuote)
                    .padding(.horizontal, DesignTokens.Mac.composerPadding + DesignTokens.Mac.composerTextInset)
                    .transition(.opacity)
            }
            if !draft.attachments.isEmpty {
                ComposerAttachments(attachments: draft.attachments, side: DesignTokens.Chat.inputTile, tapped: { focused.wrappedValue = true }) { draft.detach($0) }
                    .transition(.opacity)
            }
            HStack(alignment: .bottom, spacing: DesignTokens.Mac.composerGap) {
                if let attachFrom { attachButton(attachFrom) }
                HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Chat.listMarkerGap) {
                    skillTag
                    field
                        .textFieldStyle(.plain)
                        .onKeyPress(keys: [.return], phases: .down) { press in
                            guard press.modifiers.contains(.shift) else { return .ignored }
                            return NSApp.sendAction(#selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)), to: nil, from: nil) ? .handled : .ignored
                        }
                }
                .padding(.vertical, DesignTokens.Mac.composerTextInset)
                .padding(.leading, attachFrom == nil ? DesignTokens.Mac.composerTextInset * 2 : 0)
                .frame(minHeight: DesignTokens.Mac.composerButton)
                if buttons.stopBeside {
                    Button { stop?() } label: {
                        Icon(.playerStop, size: DesignTokens.Mac.composerIcon)
                    }
                    .buttonStyle(round(.soft))
                    .disabled(stop == nil)
                    .help(L.text("chat.stop"))
                    .accessibilityLabel(Text(L.text("chat.stop")))
                    .accessibilityIdentifier("chat.stopBesideSend")
                    .transition(.opacity)
                }
                if buttons.primary != nil {
                    Button(action: pressPrimary) {
                        primaryIcon(size: DesignTokens.Mac.composerIcon)
                    }
                    .buttonStyle(round(.solid))
                    .disabled(!primaryEnabled)
                    .help(L.text(primaryStops ? "chat.stop" : "chat.send"))
                    .accessibilityLabel(Text(L.text(primaryStops ? "chat.stop" : "chat.send")))
                    .accessibilityIdentifier(primaryStops ? "chat.stop" : "chat.send")
                    .transition(.opacity)
                }
            }
            .padding(DesignTokens.Mac.composerPadding)
        }
        .background {
            Color.clear
                .contentShape(Self.shape)
                .onTapGesture { focused.wrappedValue = true }
                .accessibilityHidden(true)
        }
        .clipShape(Self.shape)
        .animation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: buttons)
        .glassEffect(.regular, in: Self.shape)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat.composer")
    }

    private func attachButton(_ attach: @escaping (AttachOrigin) -> Void) -> some View {
        Menu {
            Button(L.text("attach.menu.files")) { attach(.files) }
            Button(L.text("attach.menu.photos")) { attach(.photos) }
        } label: {
            Icon(.plus, size: DesignTokens.Mac.composerIcon)
        }
        .menuStyle(.button)
        .menuIndicator(.hidden)
        .buttonStyle(round(.line))
        .fixedSize()
        .help(L.text("attach.title"))
        .accessibilityLabel(Text(L.text("attach.title")))
        .accessibilityIdentifier("chat.attach")
    }

    private func round(_ look: DotButtonStyle.Look) -> DotButtonStyle {
        DotButtonStyle(look: look, dot: DesignTokens.Mac.composerButton, target: DesignTokens.Mac.composerButton)
    }
}
#endif
