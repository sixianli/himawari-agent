#if os(macOS)
import HimawariDesign
import SwiftUI

extension ChatInputBar {
    private static let inset = (DesignTokens.Size.composerHeight - DesignTokens.Size.composerButton) / 2

    var macBody: some View {
        HStack(alignment: .bottom, spacing: DesignTokens.Size.composerGap) {
            HStack(alignment: .firstTextBaseline, spacing: DesignTokens.Chat.listMarkerGap) {
                skillTag
                field
            }
            .padding(.horizontal, DesignTokens.Size.composerPadding)
            .frame(minHeight: DesignTokens.Size.composerButton)
            if buttons.stopBeside {
                Button { stop?() } label: {
                    Icon(.playerStop, size: DesignTokens.IconSize.glassButton)
                        .frame(width: DesignTokens.IconSize.glassButton, height: DesignTokens.IconSize.glassButton)
                }
                .buttonBorderShape(.circle)
                .controlSize(.large)
                .tint(Color.hmText)
                .buttonStyle(.bordered)
                .foregroundStyle(Color.hmText)
                .disabled(stop == nil)
                .accessibilityLabel(Text(L.text("chat.stop")))
                .accessibilityIdentifier("chat.stopBesideSend")
                .transition(.opacity)
            }
            if buttons.primary != nil {
                macPrimaryButton
                    .transition(.opacity)
            }
        }
        .padding(Self.inset)
        .frame(minHeight: DesignTokens.Size.composerHeight)
        .background {
            Color.clear
                .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Radius.composer, style: .continuous))
                .onTapGesture { focused.wrappedValue = true }
                .accessibilityHidden(true)
        }
        .animation(.easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: buttons)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.composer, style: .continuous))
    }

    @ViewBuilder
    private var macPrimaryButton: some View {
        let button = Button(action: pressPrimary) {
            primaryIcon(size: DesignTokens.IconSize.glassButton)
        }
        .buttonBorderShape(.circle)
        .controlSize(.large)
        .tint(Color.hmText)
        .disabled(!primaryEnabled)
        .accessibilityLabel(Text(L.text(primaryStops ? "chat.stop" : "chat.send")))
        .accessibilityIdentifier(primaryStops ? "chat.stop" : "chat.send")
        if primaryEnabled {
            button.prominentButton(.bordered)
        } else {
            button.buttonStyle(.bordered).foregroundStyle(Color.hmText)
        }
    }
}
#endif
