import HimawariCore
import HimawariDesign
import SwiftUI

extension VoiceStatus {
    var text: String {
        switch self {
        case .opening: L.text("voice.status.opening")
        case .connecting: L.text("voice.status.connecting")
        case .listening: L.text("voice.status.listening")
        case .speaking: L.text("voice.status.speaking")
        case .working: L.text("voice.status.working")
        case .askingOwner: L.text("voice.status.asking")
        case .muted: L.text("voice.status.muted")
        case .reconnecting: L.text("voice.status.reconnecting")
        }
    }

    var hasSound: Bool {
        switch self {
        case .connecting, .listening, .speaking, .working, .askingOwner: true
        case .opening, .muted, .reconnecting: false
        }
    }

    var mood: AvatarMood {
        switch self {
        case .opening, .connecting: .preparing
        case .listening: .listening
        case .speaking: .answering
        case .working: .working
        case .askingOwner: .waiting
        case .muted: .idle
        case .reconnecting: .offline
        }
    }
}

extension VoiceNote {
    var text: String {
        switch self {
        case .betterComing: L.text("voice.note.betterComing")
        case .better: L.text("voice.note.better")
        case .phone: L.text("voice.note.phone")
        case .phoneNoTime: L.text("voice.note.phoneNoTime")
        case .deaf: L.text("voice.note.deaf")
        }
    }
}

extension MessageCall.Ending {
    var text: String {
        switch self {
        case .saidHere: L.text("voice.cut")
        case .stoppedReading: L.text("voice.cut.reading")
        }
    }
}

struct VoiceCutLine: View {
    let ending: MessageCall.Ending

    var body: some View {
        Text(ending.text)
            .hmType(DesignTokens.TypeScale.caption)
            .foregroundStyle(Color.hmMuted)
            .padding(.horizontal, DesignTokens.Chat.callCutEdge)
            .accessibilityIdentifier("voice.cut")
    }
}

struct VoiceIgnoredLine: View {
    let words: String
    let claim: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DesignTokens.Chat.listGap) { content }
            VStack(spacing: 0) { content }
        }
        .hmType(DesignTokens.TypeScale.caption)
        .padding(.horizontal, DesignTokens.Chat.callCutEdge)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private var content: some View {
        Text(L.text("voice.ignored"))
            .foregroundStyle(Color.hmMuted)
            .accessibilityIdentifier("voice.ignored")
        Button(action: claim) {
            Text(L.text("voice.ignored.mine"))
                .underline()
                .foregroundStyle(Color.hmText)
                .frame(minWidth: DesignTokens.Size.minTapTarget, minHeight: DesignTokens.Size.minTapTarget)
                .contentShape(Rectangle())
        }
        .accessibilityHint(words)
        .accessibilityIdentifier("voice.ignored.mine")
    }
}

struct VoiceCaptionBubble: View {
    let call: VoiceConversation
    let spot: VoiceCaptions.Spot
    let herWidth: CGFloat
    let ownerWidth: CGFloat

    var body: some View {
        let text = call.caption(spot.id)
        VStack(alignment: .leading, spacing: DesignTokens.Chat.listGap) {
            if spot.role == .system {
                VoiceIgnoredLine(words: text) { call.claimIgnored() }
            } else if spot.role == .owner {
                OwnerBubble(text: text, maxWidth: ownerWidth)
            } else {
                HerBubble(text: text, maxWidth: herWidth)
                if spot.cut { VoiceCutLine(ending: .saidHere) }
            }
        }
    }
}

struct VoiceCaptionKeeper: View {
    let call: VoiceConversation
    let store: ChatStore
    let threadId: String

    private var arrived: [String] {
        call.captionSpots(in: threadId).compactMap(\.becomes).filter { store.isReadable($0, in: threadId) }
    }

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .onAppear { call.isShown = { [store, threadId] id in store.isReadable(id, in: threadId) } }
            .onChange(of: arrived, initial: true) { _, arrived in
                if !arrived.isEmpty { call.messagesChanged() }
            }
    }
}

#if os(iOS)
struct VoiceCallBar: View {
    let call: VoiceConversation
    let status: VoiceStatus
    let metrics: ComposerMetrics
    let stacked: Bool
    let type: () -> Void

    var body: some View {
        if stacked {
            VStack(spacing: 0) {
                state.padding(.top, DesignTokens.Chat.inputTextInset)
                HStack(spacing: 0) {
                    typeButton
                    Spacer(minLength: 0)
                    muteButton
                    endButton
                }
            }
        } else {
            HStack(spacing: 0) {
                typeButton
                state.frame(maxWidth: .infinity)
                muteButton
                endButton
            }
            .frame(minHeight: metrics.row)
        }
    }

    private var note: VoiceNote? { call.voiceNote }

    private var state: some View {
        VStack(spacing: DesignTokens.Chat.callWaveGap) {
            VoiceCallWave(call: call, moves: status.hasSound)
            Text(status.text)
                .hmType(DesignTokens.TypeScale.groupLabel)
                .foregroundStyle(status == .speaking || status == .listening ? Color.hmText : Color.hmMuted)
                .multilineTextAlignment(.center)
                .lineLimit(stacked ? 3 : 1)
                .minimumScaleFactor(stacked ? 1 : 0.8)
                .contentTransition(.opacity)
            if let note, status == .listening || status == .speaking || status == .working {
                Text(note.text)
                    .hmType(DesignTokens.TypeScale.caption)
                    .foregroundStyle(Color.hmMuted)
                    .multilineTextAlignment(.center)
                    .lineLimit(stacked ? 3 : 1)
                    .minimumScaleFactor(stacked ? 1 : 0.8)
                    .contentTransition(.opacity)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.updatesFrequently)
        .accessibilityIdentifier("voice.status")
    }

    private var typeButton: some View {
        button(.keyboard, label: "voice.type", id: "voice.type", look: .line, action: type)
    }

    private var muteButton: some View {
        button(
            call.muted ? .microphoneOff : .microphone,
            label: call.muted ? "voice.unmute" : "voice.mute",
            id: "voice.mute",
            look: call.muted ? .solid : .line
        ) { call.toggleMute() }
    }

    private var endButton: some View {
        button(.x, label: "voice.end", id: "voice.end", look: .solid) { call.hangUp() }
    }

    private func button(_ icon: IconName, label: String, id: String, look: DotButtonStyle.Look, action: @escaping () -> Void) -> some View {
        Button(action: action) { Icon(icon, size: metrics.icon) }
            .buttonStyle(DotButtonStyle(look: look, dot: metrics.dot, target: metrics.target))
            .accessibilityLabel(Text(L.text(label)))
            .accessibilityIdentifier(id)
    }
}

struct VoiceCallWave: View {
    let call: VoiceConversation
    let moves: Bool
    @State private var levels: [Double] = []
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.stillFrames) private var stillFrames

    private static let bars = Int(DesignTokens.Chat.callBars)

    private var listens: Bool { moves && !reduceMotion }

    var body: some View {
        HStack(spacing: DesignTokens.Chat.callBarGap) {
            ForEach(0 ..< Self.bars, id: \.self) { index in
                let level = listens ? VoiceWaveShape.level(at: index, of: Self.bars, in: levels) : 0
                Capsule()
                    .fill(level > 0 ? Color.hmText : Color.hmMuted)
                    .frame(width: DesignTokens.Chat.callBarWidth, height: DesignTokens.Chat.callBarWidth + (DesignTokens.Chat.callWaveHeight - DesignTokens.Chat.callBarWidth) * level)
            }
        }
        .frame(height: DesignTokens.Chat.callWaveHeight)
        .animation(.linear(duration: DesignTokens.Chat.inputWaveSeconds), value: levels)
        .accessibilityHidden(true)
        .task(id: listens) {
            guard listens else { return levels = [] }
            guard !stillFrames else { return levels = Array(call.levels().suffix(Self.bars / 2 + 1)) }
            while !Task.isCancelled {
                let next = VoiceWaveShape.pushing(call.levels().last ?? 0, onto: levels, bars: Self.bars)
                if next != levels { levels = next }
                try? await Task.sleep(for: .seconds(DesignTokens.Chat.inputWaveSeconds))
            }
        }
    }
}
#endif

enum VoiceWaveShape {
    static func pushing(_ level: Double, onto levels: [Double], bars: Int) -> [Double] {
        Array((levels + [level]).suffix(bars / 2 + 1))
    }

    static func level(at index: Int, of bars: Int, in levels: [Double]) -> Double {
        let age = abs(index - bars / 2)
        return age < levels.count ? levels[levels.count - 1 - age] : 0
    }
}

struct VoiceUsedUp: Identifiable {
    let spokenSeconds: Int?
    let id = "voice.usedUp"
}

struct VoiceUsedUpSheet: View {
    let spokenSeconds: Int?
    let close: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                Text(L.text("voice.usedUp.title"))
                    .hmType(DesignTokens.TypeScale.sheetTitle)
                    .foregroundStyle(Color.hmText)
                    .accessibilityAddTraits(.isHeader)
                Text(words)
                    .hmType(DesignTokens.TypeScale.body)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DesignTokens.Size.pagePaddingX)
            .padding(.top, DesignTokens.Chat.cardGroupGap * 2)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            Button(action: close) {
                Text(L.text("voice.usedUp.ok")).frame(maxWidth: .infinity)
            }
            .prominentButton()
            .controlSize(.large)
            .padding(DesignTokens.Size.pagePaddingX)
            .accessibilityIdentifier("voice.usedUp.ok")
        }
        .background(Color.hmBackground)
    }

    private var words: String {
        guard let spokenSeconds, spokenSeconds >= 60 else { return L.text("voice.usedUp.body") }
        let spoken = Duration.seconds(spokenSeconds).formatted(.units(allowed: [.hours, .minutes], width: .wide))
        return L.format("voice.usedUp.bodySpoken", spoken)
    }
}
