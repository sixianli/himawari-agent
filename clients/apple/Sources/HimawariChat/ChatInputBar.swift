import HimawariCore
import HimawariDesign
import SwiftUI

enum AttachOrigin {
    case files
    case photos
}

struct ChatInputBar: View {
    @Bindable var draft: ComposerDraft
    var focused: FocusState<Bool>.Binding
    let sending: Bool
    let answering: Bool
    var quote: BubbleQuote?
    var voice: (any ChatVoiceInput)?
    var placeholder = L.text("chat.input.placeholder")
    var dictating = false
    var offline = false
    var openAttach: (() -> Void)?
    var attachFrom: ((AttachOrigin) -> Void)?
    var stop: (() -> Void)?
    var cancelQuote: () -> Void = {}
    var startDictation: () -> Void = {}
    var finishDictation: () -> Void = {}
    var discardDictation: () -> Void = {}
    let send: () -> Void

    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) var reduceMotion

    var buttons: ComposerButtons {
        ComposerButtons(hasContent: draft.hasContent, answering: answering, dictating: dictating)
    }

    var primaryStops: Bool { buttons.primary == .stop }

    var primaryEnabled: Bool {
        primaryStops ? stop != nil : draft.hasContent && !sending
    }

    func pressPrimary() {
        if primaryStops { stop?() } else { send() }
    }

    private var hint: String {
        if offline { return L.text("chat.offline") }
        return draft.skill == nil ? placeholder : L.text("chat.skill.placeholder")
    }

    @ViewBuilder
    var skillTag: some View {
        if let skill = draft.skill {
            ComposerSkillTag(skill: skill) {
                withAnimation(reduceMotion ? nil : .easeInOut(duration: DesignTokens.Chat.composerSwapSeconds)) { draft.skill = nil }
            }
            .transition(.opacity)
        }
    }

    var field: some View {
        TextField(hint, text: $draft.text, axis: .vertical)
            .chatType(DesignTokens.TypeScale.body, script: ChatScript.of(draft.text))
            .foregroundStyle(Color.hmText)
            .lineLimit(1...Int(DesignTokens.Chat.inputLines))
            .accessibilityIdentifier("chat.input")
            .focused(focused)
            .submitLabel(.send)
            .onSubmit(send)
    }

    func primaryIcon(size: CGFloat) -> some View {
        ZStack {
            Icon(.arrowUp, size: size)
                .opacity(primaryStops ? 0 : 1)
            Icon(.playerStop, size: size)
                .opacity(primaryStops ? 1 : 0)
        }
        .frame(width: size, height: size)
    }

    var body: some View {
        #if os(macOS)
        macBody
        #else
        phoneBody
        #endif
    }
}
