import HimawariCore
import HimawariDesign
import SwiftUI

public struct ListenElapsedText: View {
    private let startedAt: Date
    private let now: Date?

    public init(startedAt: Date, now: Date? = nil) {
        self.startedAt = startedAt
        self.now = now
    }

    public var body: some View {
        if let now {
            Text(Self.clock(now.timeIntervalSince(startedAt)))
        } else {
            Text(timerInterval: startedAt...Date.distantFuture, countsDown: false, showsHours: false)
        }
    }

    public static func clock(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        return Duration.seconds(total).formatted(.time(pattern: total >= 3600 ? .hourMinuteSecond : .minuteSecond))
    }
}

public struct ListenLockBanner: View {
    private let state: ListenLiveState
    private let now: Date?
    private let pause: AnyView
    private let stop: AnyView

    public init<Pause: View, Stop: View>(state: ListenLiveState, now: Date? = nil, @ViewBuilder pause: (Text) -> Pause, @ViewBuilder stop: (Text) -> Stop) {
        self.state = state
        self.now = now
        self.pause = AnyView(pause(Text(L.text("live.pause"))).listenSecondaryButton(fill: .hmSurface))
        self.stop = AnyView(stop(Text(L.text("live.stop"))).listenPrimaryButton())
    }

    public var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: DesignTokens.Size.rowGap) {
                heading
                pause
                stop
            }
            VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
                heading
                HStack(spacing: DesignTokens.Size.rowGap) {
                    pause
                    stop
                }
            }
        }
        .padding(DesignTokens.Size.cardPaddingX)
    }

    private var heading: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
                Text(L.text(state.phase == .paused ? "live.paused" : "live.listening"))
                    .font(.headline)
                    .foregroundStyle(Color.hmText)
                subtitle
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var subtitle: some View {
        if let now {
            Text("\(ListenText.source(state.route)) · \(ListenText.elapsed(now.timeIntervalSince(state.startedAt)))")
        } else {
            HStack(spacing: 0) {
                Text("\(ListenText.source(state.route)) · ")
                ListenElapsedText(startedAt: state.startedAt)
            }
        }
    }
}

public struct ListenCallPanel: View {
    private let state: ListenLiveState
    private let levels: [Double]

    public init(state: ListenLiveState, levels: [Double]) {
        self.state = state
        self.levels = levels
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.textGap) {
            ListenPanelHeading(title: L.text("live.calling"))
            Text("\(Text(state.heard))\(Text(state.heardTail).foregroundStyle(Color.hmMuted))")
                .font(.title3)
                .frame(maxWidth: .infinity, alignment: .leading)
            VoiceLevels(levels: levels, color: Color.hmMuted)
                .frame(height: DesignTokens.Size.voiceLevels)
        }
        .foregroundStyle(Color.hmText)
        .padding(DesignTokens.Size.cardPaddingX)
        .modifier(LockPanelBackground())
    }
}

public struct ListenAskPanel<NotMe: View, ItsMe: View>: View {
    private let state: ListenLiveState
    private let notMe: NotMe
    private let itsMe: ItsMe

    public init(state: ListenLiveState, @ViewBuilder notMe: (AnyView) -> NotMe, @ViewBuilder itsMe: (AnyView) -> ItsMe) {
        self.state = state
        self.notMe = notMe(AnyView(Text(L.text("live.notMe")).frame(maxWidth: .infinity)))
        self.itsMe = itsMe(AnyView(Label(L.text("live.itsMe"), systemImage: "faceid").frame(maxWidth: .infinity)))
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: DesignTokens.Size.rowGap) {
            ListenPanelHeading(title: L.text("live.ask"))
            Text(ListenText.askExplanation(heard: state.heard, reason: state.refusal ?? .speakerUnconfirmed))
                .font(.subheadline)
                .foregroundStyle(Color.hmMuted)
                .frame(maxWidth: .infinity, alignment: .leading)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: DesignTokens.Size.textGap) { buttons }
                VStack(spacing: DesignTokens.Size.textGap) { buttons }
            }
        }
        .foregroundStyle(Color.hmText)
        .padding(DesignTokens.Size.cardPaddingX)
        .modifier(LockPanelBackground())
    }

    @ViewBuilder
    private var buttons: some View {
        notMe.listenSecondaryButton()
        itsMe.listenPrimaryButton()
    }
}

struct ListenPanelHeading: View {
    let title: String

    var body: some View {
        HStack(spacing: DesignTokens.Size.rowGap) {
            SunflowerMark()
                .frame(width: DesignTokens.Chat.liveActivityMark, height: DesignTokens.Chat.liveActivityMark)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
        }
    }
}

extension View {
    func listenSecondaryButton(fill: Color = .hmFill) -> some View {
        buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(fill)
            .foregroundStyle(Color.hmText)
    }

    func listenPrimaryButton() -> some View {
        buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(Color.hmText)
            .foregroundStyle(Color.hmOnText)
    }
}

struct LockPanelBackground: ViewModifier {
    func body(content: Content) -> some View {
        content
            .background(Color.hmSurface, in: RoundedRectangle(cornerRadius: DesignTokens.Radius.card, style: .continuous))
    }
}
