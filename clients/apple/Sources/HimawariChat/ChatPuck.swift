import OSLog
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
            case .preparing, .stalled: return .preparing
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
}

extension ChatStore {
    public func herPageMood(in threadId: String?, ownerAwaited: Bool) -> AvatarMood {
        guard let threadId else { return offlineShown ? .offline : .idle }
        let mood = AvatarMood.chat(
            line: newestState(in: threadId),
            offline: offlineShown,
            awaitingReply: awaitsReply(in: threadId),
            composing: false,
            ownerAwaited: ownerAwaited
        )
        return mood.passes ? .idle : mood
    }
}

extension AvatarStep {
    static func chat(line: ProcessLine?, motion: String?) -> AvatarStep {
        guard case let .working(doing) = line, doing.activity == .step else { return .unlisted }
        return AvatarStep(motion: motion)
    }
}

struct ChatPuckSides: DynamicProperty {
    @PuckSide var large: CGFloat
    @PuckSide(DesignTokens.Chat.puckRestSize, upTo: DesignTokens.Chat.puckRestLargestSize) var small: CGFloat

    init() {}

    func side(atLatest: Bool) -> CGFloat { atLatest ? large : small }
}

struct ChatPuck: View {
    static let passedFor: Duration = .seconds(4)
    static let failedFor: Duration = .seconds(6)

    var state: TranscriptState?
    let mood: AvatarMood
    let step: AvatarStep
    let open: (() -> Void)?
    var fixedSide: CGFloat?
    @State private var passing: AvatarMood?
    private let sides = ChatPuckSides()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if let open {
                Button { Logger(subsystem: "win.siyi.himawari.app", category: "tap-probe").notice("TAP_PROBE puck"); open() } label: { disc }
                    .buttonStyle(ProbePressable())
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
        .background {
            if fixedSide == nil, state?.sightOpen != true { CircleHalo(inner: side / 2, outer: side / 2 + DesignTokens.Chat.edgeHaloRing) }
        }
        .animation(.puck(reduceMotion: reduceMotion), value: atLatest)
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

    private var atLatest: Bool { state.map { $0.nearLatest && !$0.sightOpen } ?? true }

    private var side: CGFloat { fixedSide ?? sides.side(atLatest: atLatest) }

    private var fullSide: CGFloat { fixedSide ?? sides.large }

    private var disc: some View {
        GlassAvatar(side: fullSide, mood: shown, step: step)
            .scaleEffect(side / fullSide)
            .frame(width: side, height: side)
    }
}

extension Animation {
    static func puck(reduceMotion: Bool) -> Animation? {
        reduceMotion ? nil : .smooth(duration: Double(DesignTokens.Chat.puckGrowSeconds))
    }
}

#if os(iOS)
struct HeaderFade: View {
    let state: TranscriptState
    let inCall: Bool
    let underFlower: Bool
    private let sides = ChatPuckSides()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            let inset = proxy.safeAreaInsets.top
            let height = inset + reach
            let soft = inCall ? DesignTokens.Chat.edgeSoft : height
            EdgeFade(.top, height: height, solid: 1 - soft / height)
                .offset(y: -inset)
        }
        .animation(.puck(reduceMotion: reduceMotion), value: reach)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var reach: CGFloat {
        if state.sightBottom > 0 { return state.sightBottom + DesignTokens.Chat.edgeSoft }
        guard underFlower else { return 0 }
        let flower = sides.side(atLatest: state.nearLatest && !state.sightOpen)
        return DesignTokens.Chat.puckTop + (inCall ? flower + DesignTokens.Chat.edgeSoft : flower / 2)
    }
}
#endif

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

struct EmptyChatMark: View {
    private static let pixels = Int(DesignTokens.Chat.emptyMark * 3)

    @State private var start = Date()

    var body: some View {
        VStack(spacing: DesignTokens.Chat.emptyWordmarkGap) {
            LookMark(motion: .growingOnce(from: start), pixels: Self.pixels)
                .frame(width: DesignTokens.Chat.emptyMark, height: DesignTokens.Chat.emptyMark)
            Wordmark(size: DesignTokens.Chat.emptyWordmarkSize, lineHeight: DesignTokens.Avatar.wordmarkLineHeight)
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

struct ProbePressable: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        PressableButtonStyle().makeBody(configuration: configuration)
            .onChange(of: configuration.isPressed) { _, pressed in
                Logger(subsystem: "win.siyi.himawari.app", category: "tap-probe").notice("TAP_PROBE pressed=\(pressed, privacy: .public)")
            }
            .onAppear { Logger(subsystem: "win.siyi.himawari.app", category: "tap-probe").notice("TAP_PROBE puck appears") }
            .onDisappear { Logger(subsystem: "win.siyi.himawari.app", category: "tap-probe").notice("TAP_PROBE puck disappears") }
    }
}
