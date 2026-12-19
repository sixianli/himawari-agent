import HimawariCore
import HimawariDesign
import SwiftUI

enum ComposerTrailing: Equatable {
    case stop
    case send
    case stopAndSend
    case idle

    static func choose(hasContent: Bool, answering: Bool) -> ComposerTrailing {
        switch (hasContent, answering) {
        case (true, true): .stopAndSend
        case (true, false): .send
        case (false, true): .stop
        case (false, false): .idle
        }
    }

    var primaryStops: Bool { self == .stop }
}

struct ChatInputBar: View {
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let sending: Bool
    let answering: Bool
    var hasAttachments = false
    var voice = false
    var dictating = false
    var offline = false
    var openAttach: (() -> Void)?
    var stop: (() -> Void)?
    var toggleDictation: () -> Void = {}
    let send: () -> Void

    @ScaledMetric(relativeTo: .body) private var buttonSize = DesignTokens.Size.composerButton
    @ScaledMetric(relativeTo: .body) private var iconSize = DesignTokens.IconSize.glassButton

    private static let inset = (DesignTokens.Size.composerHeight - DesignTokens.Size.composerButton) / 2

    private var hasContent: Bool {
        hasAttachments || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var trailing: ComposerTrailing {
        ComposerTrailing.choose(hasContent: hasContent, answering: answering)
    }

    private var canSend: Bool {
        !sending && hasContent
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: DesignTokens.Size.composerGap) {
            if let openAttach {
                circle(.plus, label: L.text("attach.add"), prominent: false, action: openAttach)
            }
            middle
            if voice, trailing != .stopAndSend {
                circle(.microphone, label: L.text(dictating ? "chat.dictate.stop" : "chat.dictate"), prominent: dictating, action: toggleDictation)
                    .accessibilityIdentifier("chat.microphone")
            }
            if trailing == .stopAndSend {
                circle(.playerStop, label: L.text("chat.stop"), prominent: false) { stop?() }
                    .disabled(stop == nil)
                    .accessibilityIdentifier("chat.stopBesideSend")
                    .transition(.opacity)
            }
            if trailing != .idle {
                primaryButton
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Self.inset)
        .padding(.vertical, Self.inset)
        .frame(minHeight: DesignTokens.Size.composerHeight)
        .background {
            Color.clear
                .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Radius.composer, style: .continuous))
                .onTapGesture { focused.wrappedValue = true }
                .accessibilityHidden(true)
        }
        .animation(.easeInOut(duration: DesignTokens.Chat.composerSwapSeconds), value: trailing)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.composer, style: .continuous))
        .keepsKeyboardOnTap()
    }

    @ViewBuilder
    private var primaryButton: some View {
        let stops = trailing.primaryStops
        let enabled = stops ? stop != nil : canSend
        let button = Button(action: stops ? { stop?() } : send) {
            ZStack {
                Icon(.arrowUp, size: iconSize)
                    .opacity(stops ? 0 : 1)
                Icon(.playerStop, size: iconSize)
                    .opacity(stops ? 1 : 0)
            }
            .frame(width: iconSize, height: iconSize)
        }
        .buttonBorderShape(.circle)
        .controlSize(.large)
        .tint(Color.hmText)
        .disabled(!enabled)
        .accessibilityLabel(Text(L.text(stops ? "chat.stop" : "chat.send")))
        .accessibilityIdentifier(stops ? "chat.stop" : "chat.send")
        if enabled {
            button.buttonStyle(.borderedProminent).foregroundStyle(Color.hmOnText)
        } else {
            button.buttonStyle(.bordered).foregroundStyle(Color.hmText)
        }
    }

    private var middle: some View {
        TextField(L.text(offline ? "chat.offline" : "chat.input.placeholder"), text: $text, axis: .vertical)
            .chatType(DesignTokens.TypeScale.body, script: ChatScript.of(text))
            .foregroundStyle(Color.hmText)
            .lineLimit(1...6)
            .accessibilityIdentifier("chat.input")
            .focused(focused)
            .submitLabel(.send)
            .onSubmit(send)
            .padding(.horizontal, DesignTokens.Size.composerPadding)
            .frame(minHeight: buttonSize)
    }

    @ViewBuilder
    private func circle(_ icon: IconName, label: String, prominent: Bool, action: @escaping () -> Void) -> some View {
        let button = Button(action: action) {
            Icon(icon, size: iconSize)
                .frame(width: iconSize, height: iconSize)
        }
        .buttonBorderShape(.circle)
        .controlSize(.large)
        .tint(Color.hmText)
        .accessibilityLabel(Text(label))
        if prominent {
            button.buttonStyle(.borderedProminent).foregroundStyle(Color.hmOnText)
        } else {
            button.buttonStyle(.bordered).foregroundStyle(Color.hmText)
        }
    }
}
