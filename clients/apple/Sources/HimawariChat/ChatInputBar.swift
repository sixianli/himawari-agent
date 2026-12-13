import HimawariCore
import HimawariDesign
import SwiftUI

enum ComposerTrailing: Equatable {
    case stop
    case send
    case stopAndSend
    case idle

    static func choose(hasContent: Bool, stoppable: Bool, sending: Bool) -> ComposerTrailing {
        if hasContent { return stoppable && !sending ? .stopAndSend : .send }
        return stoppable ? .stop : .idle
    }
}

struct ChatInputBar: View {
    @Binding var text: String
    var focused: FocusState<Bool>.Binding
    let sending: Bool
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
        ComposerTrailing.choose(hasContent: hasContent, stoppable: stop != nil, sending: sending)
    }

    private var canSend: Bool {
        !sending && hasContent
    }

    var body: some View {
        HStack(alignment: .bottom, spacing: DesignTokens.Size.composerGap) {
            if let openAttach {
                circle(.plus, label: L.text("attach.add"), fill: Color.hmFill, foreground: Color.hmText, action: openAttach)
            }
            middle
            if voice, trailing != .stopAndSend {
                circle(.microphone, label: L.text(dictating ? "chat.dictate.stop" : "chat.dictate"), fill: dictating ? Color.hmText : Color.hmFill, foreground: dictating ? Color.hmOnText : Color.hmText, action: toggleDictation)
                    .accessibilityIdentifier("chat.microphone")
            }
            switch trailing {
            case .stop:
                circle(.playerStop, label: L.text("chat.stop"), fill: Color.hmText, foreground: Color.hmOnText) { stop?() }
                    .accessibilityIdentifier("chat.stop")
                    .transition(.scale.combined(with: .opacity))
            case .stopAndSend:
                circle(.playerStop, label: L.text("chat.stop"), fill: Color.hmFill, foreground: Color.hmText) { stop?() }
                    .accessibilityIdentifier("chat.stopBesideSend")
                    .transition(.scale.combined(with: .opacity))
                sendButton
                    .transition(.scale.combined(with: .opacity))
            case .send:
                sendButton
                    .transition(.scale.combined(with: .opacity))
            case .idle:
                EmptyView()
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
        .animation(.easeInOut(duration: 0.15), value: hasContent)
        .animation(.easeInOut(duration: 0.15), value: sending)
        .animation(.easeInOut(duration: 0.15), value: stop == nil)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.composer, style: .continuous))
        .keepsKeyboardOnTap()
    }

    private var sendButton: some View {
        Button(action: sending ? (stop ?? send) : send) {
            ZStack {
                if sending {
                    ProgressView()
                        .tint(Color.hmOnText)
                } else {
                    Icon(.arrowUp, size: iconSize)
                        .foregroundStyle(Color.hmOnText)
                }
            }
            .frame(width: buttonSize, height: buttonSize)
            .background(Color.hmText, in: Circle())
        }
        .buttonStyle(.pressable)
        .disabled(sending ? stop == nil : !canSend)
        .accessibilityLabel(Text(L.text(sending ? "chat.queued.sending" : "chat.send")))
        .accessibilityIdentifier("chat.send")
    }

    private var middle: some View {
        TextField(L.text(offline ? "chat.offline" : "chat.input.placeholder"), text: $text, axis: .vertical)
            .hmType(DesignTokens.TypeScale.body)
            .foregroundStyle(Color.hmText)
            .lineLimit(1...6)
            .accessibilityIdentifier("chat.input")
            .focused(focused)
            .submitLabel(.send)
            .onSubmit(send)
            .padding(.horizontal, DesignTokens.Size.composerPadding)
            .frame(minHeight: buttonSize)
    }

    private func circle(_ icon: IconName, label: String, fill: Color, foreground: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Icon(icon, size: iconSize)
                .foregroundStyle(foreground)
                .frame(width: buttonSize, height: buttonSize)
                .background(fill, in: Circle())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(Text(label))
    }
}
