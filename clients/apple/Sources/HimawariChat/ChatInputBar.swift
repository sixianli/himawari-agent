import HimawariCore
import HimawariDesign
import SwiftUI

enum AttachOrigin {
    case files
    case photos
}

struct ComposerTalk {
    let call: VoiceConversation
    let inCall: Bool
    let typing: Bool
    let status: VoiceStatus
    let step: AvatarStep
    let talk: () -> Void
    let type: () -> Void

    var showsBar: Bool { inCall && !typing }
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
    var talking: ComposerTalk?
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
        ComposerButtons(hasContent: draft.hasContent, answering: answering, dictating: dictating, talks: talking != nil, inCall: talking?.inCall ?? false)
    }

    var primaryEnabled: Bool {
        switch buttons.primary {
        case .stop: stop != nil
        case .talk: true
        case .send, nil: draft.hasContent && !sending
        }
    }

    var primaryLabel: String {
        switch buttons.primary {
        case .stop: "chat.stop"
        case .talk: talking?.inCall == true ? "voice.back" : "voice.start"
        case .send, nil: "chat.send"
        }
    }

    var primaryId: String {
        buttons.primary == .talk ? "voice.start" : primaryLabel
    }

    func pressPrimary() {
        switch buttons.primary {
        case .stop: stop?()
        case .talk: talking?.talk()
        case .send, nil: send()
        }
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
                .opacity(buttons.primary == .stop || buttons.primary == .talk ? 0 : 1)
            Icon(.playerStop, size: size)
                .opacity(buttons.primary == .stop ? 1 : 0)
            Icon(.waveform, size: size)
                .opacity(buttons.primary == .talk ? 1 : 0)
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
