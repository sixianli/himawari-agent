import HimawariCore
import HimawariDesign
import SwiftUI

extension AvatarMood {
    static func chat(line: ProcessLine?, offline: Bool, awaitingReply: Bool, composing: Bool, ownerAwaited: Bool) -> AvatarMood {
        if offline { return .offline }
        switch line {
        case .queued:
            return .preparing
        case let .working(doing):
            switch doing.activity {
            case .preparing: return .preparing
            case .thinking: return .thinking
            case .answering: return .answering
            case .step: return .working
            }
        case .waiting:
            return .waiting
        case .failed, .stopped, .done, nil:
            break
        }
        if ownerAwaited { return .waiting }
        if awaitingReply { return .preparing }
        if composing { return .listening }
        switch line {
        case .done:
            return .finished
        case .failed:
            return .failed
        case .stopped:
            return .stopped
        default:
            return .idle
        }
    }

    var passes: Bool { self == .finished || self == .failed || self == .stopped }

    var isBusy: Bool {
        switch self {
        case .preparing, .thinking, .working, .answering, .waiting, .finished, .failed, .stopped: true
        case .idle, .listening, .offline: false
        }
    }
}

extension ChatStore {
    public func herPageMood(in threadId: String?, ownerAwaited: Bool) -> AvatarMood {
        guard let threadId else { return offlineShown ? .offline : .idle }
        let mood = AvatarMood.chat(
            line: newestLine(in: threadId),
            offline: offlineShown,
            awaitingReply: awaitsReply(in: threadId),
            composing: false,
            ownerAwaited: ownerAwaited
        )
        return mood.passes ? .idle : mood
    }

    public func runningRounds(in threadId: String?) -> Int {
        threadId.flatMap { details[$0] }?.runs.filter(\.isWorking).count ?? 0
    }
}

extension AvatarStep {
    static func chat(line: ProcessLine?, motion: String?) -> AvatarStep {
        guard case let .working(doing) = line, doing.activity == .step else { return .unlisted }
        return AvatarStep(motion: motion)
    }
}

struct ChatPuck: View {
    static let passedFor: Duration = .seconds(4)
    static let failedFor: Duration = .seconds(6)

    let state: TranscriptState
    let mood: AvatarMood
    let step: AvatarStep
    let open: (() -> Void)?
    @State private var passing: AvatarMood?
    @PuckSide private var grown: CGFloat
    @PuckSide(DesignTokens.Chat.puckRestSize, upTo: DesignTokens.Chat.puckRestLargestSize) private var resting: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if let open {
                Button(action: open) { disc }
                    .buttonStyle(.pressable)
                    .contentShape(Circle())
                    .accessibilityLabel(Text(L.text("chat.herPage")))
                    .accessibilityAddTraits(.isHeader)
            } else {
                disc
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Text(verbatim: "Himawari"))
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .accessibilityIdentifier("chat.avatar.\(doing)")
        .background { CircleHalo(inner: side / 2, outer: side / 2 + DesignTokens.Chat.edgeHaloRing) }
        .animation(.puck(reduceMotion: reduceMotion), value: state.puckGrown)
        .onChange(of: shown, initial: true) { _, now in state.puckMood = now }
        .onChange(of: mood) { _, next in
            passing = next.passes ? next : nil
        }
        .task(id: passing) {
            guard let shown = passing else { return }
            try? await Task.sleep(for: shown == .failed ? Self.failedFor : Self.passedFor)
            if !Task.isCancelled, passing == shown { passing = nil }
        }
    }

    private var shown: AvatarMood {
        mood.passes ? (passing ?? .idle) : mood
    }

    private var doing: String {
        shown == .working ? "\(shown.rawValue).\(step.name)" : shown.rawValue
    }

    private var side: CGFloat { state.puckGrown ? grown : resting }

    private var disc: some View {
        GlassAvatar(side: grown, mood: shown, step: step)
            .scaleEffect(side / grown)
            .frame(width: side, height: side)
    }
}

extension Animation {
    static func puck(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .smooth(duration: Double(DesignTokens.Chat.puckGrowSeconds))
    }
}

struct ComposerFade: View {
    let covered: CGFloat

    var body: some View {
        let height = covered + DesignTokens.Chat.inputFadeRise
        EdgeFade(.bottom, height: height, solid: 1 - DesignTokens.Chat.edgeSoft / height)
            .frame(maxHeight: .infinity, alignment: .bottom)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

struct EmptyChatFlower: View {
    @State private var start = Date()

    var body: some View {
        VStack(spacing: DesignTokens.Chat.emptyWordmarkGap) {
            SunflowerMark(motion: .growingOnce(from: start))
                .frame(width: DesignTokens.Chat.emptyMark, height: DesignTokens.Chat.emptyMark)
            Wordmark(size: DesignTokens.Chat.emptyWordmarkSize, lineHeight: DesignTokens.Avatar.wordmarkLineHeight)
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
